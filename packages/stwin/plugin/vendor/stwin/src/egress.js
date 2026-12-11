// D5 (docs/PLAN-TO-100-2026-09-24.md §5, S4): a graded command has no network.
//
// The verifier runs a mission's done-when predicates, and a predicate is
// normally the mission's own test suite. Before this file, that suite ran with
// the operator's full network: a committed test could open an outbound
// connection during verification and send whatever the verifier's uid can
// read. The effect plane never sees that connection. The participant did not
// make it; the verifier did, on the participant's behalf (the same shape as
// docs/FINDING-2026-08-25-verifier-executes-participant-code.md).
//
// What this does: it wraps each graded command in a sandbox with no route off
// the machine, where the platform provides one.
//
//   linux   `unshare -rn`: a new user namespace and a new network namespace.
//           The new namespace holds only a loopback interface, and it starts
//           DOWN. Measured 2026-09-27 on Linux 6.18 with util-linux 2.39.3: with
//           lo down, `listen(127.0.0.1)` succeeds and `connect` fails
//           ENETUNREACH. A suite that starts a local test server and talks to
//           it would then FAIL correct work. This runtime's own
//           test/adapters.test.js does exactly that (test/helpers/httpd.js). So
//           lo is brought UP inside the namespace before the command runs.
//           Loopback is PRIVATE to the namespace: a server the suite starts is
//           reachable, and a listener on the host's 127.0.0.1 is not.
//           `unshare -r` maps the caller to uid 0 inside. That changes how
//           permission checks behave on the operator's own files. So when the
//           caller is not root, a nested user namespace maps the caller's own
//           uid back before exec, with no capabilities.
//           2026-10-20: where the host allows it, the same wrapper also makes
//           mount and pid namespaces and denies the writes the 2026-08-25
//           class needs ("LINUX WRITE-DENY" below), and the nested user
//           namespace is used for root too. The network half is unchanged.
//   darwin  `sandbox-exec` with a profile that denies outbound network except
//           to localhost and to unix sockets, minus the resolver socket
//           (mDNSResponder). MEASURED 2026-09-30 on macOS 26.2 (build 25C56),
//           Darwin 25.2.0, Node 22.22.0, under verify(): TCP to a non-loopback
//           address and UDP send are refused EPERM; connecting to
//           /private/var/run/mDNSResponder (either spelling) is refused;
//           dns.lookup("example.com") fails ENOTFOUND while "localhost" still
//           resolves from /etc/hosts; a suite's own IPv4 loopback server and
//           its own unix socket work; the probe below passes. (IPv6 loopback,
//           UDP loopback and TCP to 1.1.1.1:443 were measured with sandbox-exec
//           and this profile directly, not under verify().) Before
//           the resolver rule, the same profile let dns.lookup resolve, so a
//           graded test could send a payload as a DNS query. Proven by
//           test/attack/a-graded-test-cannot-ask-the-resolver.test.js.
//           NOT contained on darwin, measured the same day: loopback is the
//           HOST's loopback. sandbox-exec has no network namespace, and the
//           "localhost:*" rule every self-serving suite needs cannot tell the
//           suite's own server from a listener the host already runs, so a
//           graded command can reach any service on the host's 127.0.0.1.
//           UNVERIFIED on darwin: other routes out through a service outside the
//           sandbox (mach services such as a URL handler or a background
//           download daemon). One was measured closed: `launchctl submit`
//           from inside the profile exits 1. The rest were not tried.
//           The profile is still probed, so a profile the system rejects is
//           reported as "not contained". It is never assumed to work.
//   other   no sandbox.
//
// When no sandbox is available, the command still runs. Refusing to grade on
// every host without user namespaces would be a product decision, and it
// belongs to the founder. Nothing here stays silent, though: the verdict
// carries `egress: {contained: false, why}` into the ledger, and its `reason`
// sentence says so. That is the same shape as `uncommittedTests`: a verdict
// records what it did not check.
//
// 2026-10-20, narrower than that decision and inside it: when the WRITE half
// is not contained (`pathWrite.contained: false`) and two or more graded
// commands ran, src/verify.js does not call the run PASS — one command could
// have planted what the next ran (measured, eight ways). A single graded
// command is still graded as before, with the reason sentence saying it was
// not contained. Refusing every PASS on such a host remains the founder's.
//
// The probe runs the real wrapper around a tiny program that starts a loopback
// server and connects to it. So "available" means the sandbox started AND
// loopback works inside it. It does not only mean the binary exists.

import { spawnSync } from "node:child_process";
import { existsSync, statSync, accessSync, constants, realpathSync, mkdtempSync, mkdirSync, rmSync,
  openSync, readSync, closeSync, readFileSync } from "node:fs";
import { join, isAbsolute, dirname, basename, resolve } from "node:path";
import { tmpdir, userInfo } from "node:os";

const SYSTEM_DIRS = ["/usr/bin", "/bin", "/usr/sbin", "/sbin"];

function systemTool(name) {
  for (const d of SYSTEM_DIRS) {
    const p = join(d, name);
    if (existsSync(p)) return p;
  }
  return null;
}

/** Single-quote for /bin/sh. Applied only to strings this file owns. */
function shq(s) { return `'${String(s).replace(/'/g, `'\\''`)}'`; }

// Raise `lo` with SIOCGIFFLAGS / SIOCSIFFLAGS (0x8913 / 0x8914). Constant text,
// never built from input.
const PERL_LO_UP = 'use Socket; socket(my $s, PF_INET, SOCK_DGRAM, 0) or die "socket: $!"; '
  + 'my $ifr = pack("a16 s", "lo", 0); ioctl($s, 0x8913, $ifr) or die "SIOCGIFFLAGS: $!"; '
  + 'my $f = (unpack("a16 s", $ifr))[1]; ioctl($s, 0x8914, pack("a16 s", "lo", $f | 1)) or die "SIOCSIFFLAGS: $!";';

/** The argv that brings loopback up inside the namespace, from a system directory. */
function loUpArgv() {
  const ip = systemTool("ip");
  if (ip) return [ip, "link", "set", "lo", "up"];
  const perl = systemTool("perl");
  if (perl) return [perl, "-e", PERL_LO_UP];
  return null;
}

/** Printed to stderr when the sandbox itself could not start. It is never the graded command's output. */
export const SANDBOX_START_MARKER = "stwin-egress-sandbox: could not start";

// Later rules win in a sandbox profile, so the resolver denial comes after the
// unix-socket allowance it carves out of. mDNSResponder is the resolver every
// getaddrinfo() on macOS talks to, and it runs outside this sandbox: a graded
// test that can reach it can put a payload in a name and have mDNSResponder
// send it off the machine as a DNS query. The rule names the resolved path.
// /var/run is a symlink to /private/var/run, and the sandbox matches the path
// after resolution: measured 2026-09-30, a rule naming only
// "/var/run/mDNSResponder" left the socket reachable, and the rule below
// refuses a connect through either spelling. Every other unix socket stays
// reachable, because suites and local tools use them.
const DARWIN_RESOLVER_SOCKET = "/private/var/run/mDNSResponder";

const DARWIN_PROFILE = [
  "(version 1)",
  "(allow default)",
  "(deny network-outbound)",
  '(allow network-outbound (remote ip "localhost:*"))',
  "(allow network-outbound (remote unix-socket))",
  `(deny network-outbound (remote unix-socket (path-literal ${JSON.stringify(DARWIN_RESOLVER_SOCKET)})))`,
].join("");

const LINUX_PATH_WRITE = { contained: false, mechanism: null,
  why: "the linux sandbox is a network namespace only; it does not deny writes to the graded command's PATH directories" };

/**
 * The network-namespace-only wrapper: what every Linux graded command got
 * before 2026-10-20, and what it still gets when `linuxMountSandbox` below
 * cannot start or does not pass its probe. Its `pathWrite` is never contained.
 */
function linuxSandbox({ uid, gid }) {
  const unshare = systemTool("unshare");
  const sh = existsSync("/bin/sh") ? "/bin/sh" : null;
  if (!unshare || !sh) return { contained: false, mechanism: null, why: "no `unshare` or `/bin/sh` in the system directories" };
  const lo = loUpArgv();
  if (!lo) return { contained: false, mechanism: null, why: "no tool to raise loopback inside a network namespace (`ip` or `perl`)" };
  const dropBack = uid !== 0
    ? `${shq(unshare)} --map-user=${Number(uid)} --map-group=${Number(gid)} -- `
    : "";
  const script = `${lo.map(shq).join(" ")} >/dev/null 2>&1 || { echo ${shq(SANDBOX_START_MARKER + ": loopback")} >&2; exit 125; }; `
    + `exec ${dropBack}"$@"`;
  return {
    contained: true,
    mechanism: "linux-netns",
    wrap: (file, args) => ({ file: unshare, args: ["-rn", "--", sh, "-c", script, "sh", file, ...args] }),
    pathWrite: LINUX_PATH_WRITE,
  };
}

// ─── LINUX WRITE-DENY, 2026-10-20 ─────────────────────────────────────────
//
// Measured 2026-10-20 at c6ec692 on Linux 6.18 / util-linux 2.39.3, as root
// and as an unprivileged user: eight cases in test/attack/a-graded-test-
// cannot-write-the-path-it-is-graded-with.test.js graded an unsatisfiable
// contract PASS. Each has the same shape. Graded command 1 writes a shim (an
// `.npmrc` with `script-shell=`, a `node_modules/.bin/checker`, a staged
// `node_modules` renamed in, a `node_modules/.bin` in an ANCESTOR, or the
// checkout / its parent / HOME renamed out, planted and renamed back). Graded
// command 2 runs the shim, and the shim removes itself. The only checks were a
// snapshot before all commands and one after all of them, and those were equal.
//
// What this does, per graded command, inside `unshare -rnmpf --kill-child
// --mount-proc` (user, network, mount and pid namespaces):
//
//   * every ancestor of the checkout, of HOME and of each PATH directory, and
//     the checkout itself, is bind-mounted onto itself, outermost first. A
//     mount point cannot be renamed (EBUSY), so no directory a later command
//     resolves through can be moved away and back. Writes INSIDE them still
//     work. `/` is never bound.
//   * every existing absolute PATH directory is bound read-only (EROFS), and
//     so are the checkout's own `.npmrc` and `node_modules/.bin` when they
//     exist before the command runs.
//   * HOME is an overlay whose write layer is a tmpfs private to this one
//     command. Writes to HOME succeed and are thrown away when the command
//     ends, so nothing a command writes there (`~/.npmrc`, a shim in
//     `~/.local/bin`) reaches the next graded command or the operator.
//   * the pid namespace means every process the command started is killed
//     when it exits: a detached child cannot write after the command returned
//     (measured: without the pid namespace it can). That is what makes the
//     check src/verify.js runs BETWEEN graded commands sound.
//   * (round 3) then the root is made READ-ONLY: `/`, each pin above that
//     is not inside a hole, and every other writable mount except /proc,
//     /sys, /dev and /run. The holes stay writable: /tmp, /var/tmp, the
//     command's TMPDIR, the checkout, the checkout's git directory, HOME (its
//     discarded overlay) and the scratch tmpfs. So npm's global config and
//     npm's own code in a system or /opt prefix, `/etc`, and anything else a
//     PATH tool loads from off PATH cannot be written, by root either.
//   * the command then runs in a NESTED user namespace mapped to the caller's
//     own uid, for root too. Without it, root inside the namespace could
//     unmount the read-only binds and write (measured 2026-10-20).
//
// What it does NOT do, and src/verify.js covers by detection instead: deny
// creating `.npmrc` or `node_modules` inside the checkout, which must stay
// writable. A `node_modules`, a `.bin` entry or an `.npmrc` that appears in
// the checkout or above it between two graded commands makes the verdict
// INCONCLUSIVE (`runnerState` there).
//
// THE COSTS, stated: HOME writes do not survive from one graded command to the
// next (a contract that relies on `~/.cache` between two graded commands sees
// an empty one; the graded commands have no network, so downloads were never
// possible there). The graded command is pid 1 of its namespace, so a signal
// it sends ITSELF with no handler installed is ignored. Each graded command
// pays for some 30 extra short-lived `mount` processes. (Round 3) A graded
// command that writes outside the holes — a sibling of the checkout, /srv,
// /var/cache — is refused EROFS, which can FAIL correct work; darwin does not
// refuse those writes.

/** `p` and every ancestor of it, outermost last, never `/`. */
function selfAndAncestors(p) {
  const out = [];
  for (let a = p; a !== dirname(a); a = dirname(a)) out.push(a);
  return out;
}

const realOrNull = (p) => { try { return realpathSync(p); } catch { return null; } };
const isDir = (p) => { try { return statSync(p).isDirectory(); } catch { return false; } };

/** Characters libmount's option parser or overlayfs's `lowerdir=` cannot carry. */
const OVERLAY_UNSAFE = /[,:\\"\n]/;

/** The HOME a graded command's tools will use: `env.HOME`, or the account's when it is unset. */
function effectiveHome(env) {
  const h = env ? env.HOME : process.env.HOME;
  if (h !== undefined && h !== "") return h;
  try { return userInfo().homedir; } catch { return null; }
}

/**
 * Where the scratch mount point goes when `tmpdir()` is inside HOME, in order.
 * Each is a system temporary directory a process can make a private (0700)
 * directory in; none is ever inside HOME by the check below.
 */
const SCRATCH_OUTSIDE_HOME = ["/tmp", "/var/tmp", "/dev/shm"];

const scratchMounts = [];   // the mount points this process made, oldest first
/**
 * An empty directory this process owns, where each graded command mounts its
 * own private tmpfs (the HOME overlay's write layer, and a handle on the real
 * checkout). Outside the namespace it stays empty. Removed when this process
 * exits; recreated if something removed it. Once made it is reused, even if
 * TMPDIR changes later in this process — unless it is inside the HOME asked
 * about.
 *
 * NEVER INSIDE HOME, 2026-10-26. It used to be made in `tmpdir()` always.
 * With TMPDIR inside HOME (HOME=<b>/home, TMPDIR=<b>/home/tmp) the wrapper
 * mounted the scratch tmpfs there and then laid the HOME overlay over HOME,
 * which hid it: the checkout pin named `<scratch>/c` and found nothing, so
 * EVERY graded command reported "the egress sandbox (linux-netns) did not
 * start" (INCONCLUSIVE, fail-closed, and a real FAIL never measured), and with
 * two or more the plan's own gap ("the scratch mount point ... is inside
 * HOME") made `pathWrite` not contained. Measured on the held LV integration
 * 277f945: 374 failing test names in that layout against 1 with TMPDIR a
 * sibling of HOME. Guarded by test/attack/a-tmpdir-inside-home-is-still-
 * graded.test.js.
 *
 * So when `tmpdir()` resolves inside the graded command's HOME, the mount
 * point is made in the first of SCRATCH_OUTSIDE_HOME that is outside HOME and
 * accepts one; `scratchRelocation` says so on the verdict. When none does, it
 * stays in `tmpdir()` and the plan's gap names it — not contained, never a
 * silent pass. `home` is the HOME the graded command will get, unresolved.
 */
function scratchMountPoint(home) {
  const t = tmpdir();
  const H = home && isAbsolute(String(home)) ? realOrNull(home) : null;
  const inHome = (p) => !!H && H !== "/" && (p === H || p.startsWith(`${H}/`));
  const have = scratchMounts.find((m) => isDir(m) && !inHome(realOrNull(m) ?? m));
  if (have) return have;
  const candidates = inHome(realOrNull(t) ?? t) ? [...SCRATCH_OUTSIDE_HOME, t] : [t];
  let lastErr = null;
  for (const base of candidates) {
    const real = realOrNull(base);
    if (base !== t && (!real || inHome(real) || !isDir(real))) continue;
    try {
      const mine = mkdtempSync(join(base, "stwin-ns-"));
      scratchMounts.push(mine);
      process.once("exit", () => { try { rmSync(mine, { recursive: true, force: true }); } catch { /* best effort */ } });
      return mine;
    } catch (err) { lastErr = err; }
  }
  throw lastErr ?? Object.assign(new Error("no directory to make the scratch mount point in"), { code: "ENOENT" });
}

/**
 * The sentence the verdict carries when `tmpdir()` is inside the graded
 * command's HOME and so the scratch mount point is not in it, else null.
 */
function scratchRelocation(env, mp) {
  const t = tmpdir();
  const T = realOrNull(t) ?? t;
  const home = effectiveHome(env);
  const H = home && isAbsolute(String(home)) ? realOrNull(home) : null;
  const M = realOrNull(mp);
  if (!H || !M || !(T === H || T.startsWith(`${H}/`))) return null;
  if (M === H || M.startsWith(`${H}/`)) return null;   // not moved: the plan's gap names it
  // The second sentence is the cost of NOT passing a hole under HOME through
  // the overlay (LV-3, 2026-10-26: that pass-through let a graded command
  // rewrite the checkout's git directory and forge a PASS): TMPDIR is not a
  // writable hole that outlives a graded command in this layout. A suite that
  // leaves a file in TMPDIR for its next graded command finds it gone.
  return `TMPDIR (${t}) is inside HOME (${home}), where the per-command HOME overlay would hide a scratch mount made there, `
    + `so the scratch mount point is ${M}, outside HOME, in a directory this process created with mode 0700 and removes when it exits. `
    + `What a graded command writes into that TMPDIR (or anywhere else inside HOME but the checkout) is discarded with HOME's overlay when the command ends: `
    + `it is not a writable hole that outlives the command, and a later graded command does not see it`;
}

/**
 * The mounts for one graded command given `env` and `cwd`, and the gaps: one
 * sentence per thing the plan could not protect. Every path is resolved,
 * because a bind mount resolves symlinks itself. The spelled ancestors that
 * are symlinks cannot be pinned by a mount; src/verify.js snapshots them
 * (`runnerState` anchors) between commands instead.
 */
function linuxMountPlan(env, cwd, mp) {
  const gaps = [];
  const home = effectiveHome(env);
  let H = null;
  if (!home) gaps.push("there is no HOME to protect (HOME is unset and the account has none), so a graded command's HOME configuration is not write-protected");
  else if (!isAbsolute(home)) gaps.push(`HOME (${JSON.stringify(home)}) is not an absolute path, so no HOME configuration is write-protected`);
  else if (!isDir(home)) gaps.push(`HOME (${JSON.stringify(home)}) is not an existing directory, so a graded command could create it and plant configuration a later one reads`);
  else {
    H = realpathSync(home);
    if (H === "/") { gaps.push("HOME is `/`, and the root is never overlaid, so no HOME configuration is write-protected"); H = null; }
    else if (OVERLAY_UNSAFE.test(H)) { gaps.push(`HOME (${JSON.stringify(H)}) holds a character an overlay mount option cannot carry (, : \\ " or a newline), so HOME is not write-protected`); H = null; }
  }
  let C = null;
  if (cwd !== undefined && cwd !== null) {
    if (!isAbsolute(String(cwd))) gaps.push(`the graded command's working directory (${JSON.stringify(cwd)}) is not an absolute path, so it cannot be pinned`);
    else if (!(C = realOrNull(cwd))) gaps.push(`the graded command's working directory (${JSON.stringify(cwd)}) does not exist`);
    else if (C === "/") { gaps.push("the graded command runs in `/`, which is never bound, so the checkout cannot be pinned"); C = null; }
  }
  let M = realOrNull(mp);
  if (!M) gaps.push("the scratch mount point could not be created");
  else if (OVERLAY_UNSAFE.test(M)) { gaps.push(`the scratch mount point (${JSON.stringify(M)}) holds a character an overlay mount option cannot carry`); M = null; }
  if (M && H && (M === H || M.startsWith(`${H}/`))) gaps.push(`the scratch mount point (${M}) is inside HOME, where the overlay would hide it`);

  const inside = (p, root) => !!p && !!root && (p === root || p.startsWith(`${root}/`));
  const pathDirs = [];
  for (const d of String(env?.PATH ?? process.env.PATH ?? "").split(":")) {
    if (!d || !isAbsolute(d) || !isDir(d)) continue;   // a directory that does not exist yet: snapshotted by verify.js
    const r = realpathSync(d);
    if (r === "/") { gaps.push("`/` is on PATH, and the root is never made read-only"); continue; }
    if (inside(C, r) || inside(H, r) || inside(M, r)) {
      gaps.push(`the PATH directory ${r} contains the checkout, HOME or the scratch mount point, so it cannot be made read-only without making them read-only too`);
      continue;
    }
    if (!pathDirs.includes(r)) pathDirs.push(r);
  }

  // The writable HOLES of the read-only root (round 3, 2026-10-20, below):
  // /tmp, /var/tmp, the graded command's TMPDIR, and the checkout's own git
  // directory (`<repo>/.git/worktrees/<name>`: git writes its index there).
  // The checkout, HOME (its per-command overlay) and the scratch tmpfs are
  // separate writable mounts already.
  const holes = [];
  const addHole = (p) => {
    const r = p && isAbsolute(String(p)) ? realOrNull(p) : null;
    if (r && r !== "/" && isDir(r) && !holes.includes(r)) holes.push(r);
  };
  addHole("/tmp"); addHole("/var/tmp");
  addHole(env ? env.TMPDIR : process.env.TMPDIR);
  if (C) addHole(worktreeGitDir(C));
  const writable = [...holes, C, H, M].filter(Boolean);
  const inHole = (p) => writable.some((w) => inside(p, w));

  // Pinned by binding onto itself: the checkout's ancestors, HOME's ancestors,
  // each PATH directory's ancestors, and each hole (so the read-only remount
  // of the mount it sits on does not reach it). HOME itself is pinned by its
  // overlay, the checkout by its own bind, a PATH directory by its read-only
  // bind.
  const pin = new Set();
  const anc = (p) => selfAndAncestors(dirname(p));
  if (C) for (const a of anc(C)) pin.add(a);
  if (H) for (const a of anc(H)) pin.add(a);
  for (const d of pathDirs) for (const a of anc(d)) pin.add(a);
  for (const h of holes) if (!inside(h, H) && !inside(h, C) && !inside(h, M)) pin.add(h);
  if (H) pin.delete(H);
  if (C) pin.delete(C);
  for (const d of pathDirs) pin.delete(d);
  const depth = (p) => p.split("/").length;
  const outside = [...pin].filter((p) => !inside(p, H)).sort((a, b) => depth(a) - depth(b));
  const under = [...pin].filter((p) => inside(p, H)).sort((a, b) => depth(a) - depth(b));

  // READ-ONLY ROOT, round 3 of 2026-10-20. Remounted read-only after every
  // bind above: `/`, each pin that is not inside a hole (a pin is its own
  // mount, so the remount of `/` does not reach it: /opt and /opt/node22 for
  // a PATH directory /opt/node22/bin), and every other writable mount this
  // process can see except the pseudo-filesystems (/proc, /sys, /dev, /run)
  // and those inside a hole. Measured before it, Linux, as root and as an
  // unprivileged user owning a node prefix: graded command 1 wrote
  // `<prefix>/etc/npmrc` (npm's global config) or rewrote npm's own
  // `lib/node_modules/npm` JS, graded command 2's `npm test` ran it and it put
  // itself back — PASS with pathWrite contained. Neither is on PATH, so the
  // PATH binds did not deny it. Now any directory outside the holes refuses
  // the write (EROFS), whoever owns it.
  const pseudo = ["/proc", "/sys", "/dev", "/run"];
  const roMounts = new Set(["/"]);
  for (const p of outside) if (!inHole(p)) roMounts.add(p);
  for (const m of writableMounts()) {
    if (m === "/" || pseudo.some((x) => inside(m, x)) || inHole(m)) continue;
    roMounts.add(m);
  }
  const roRemount = [...roMounts].sort((a, b) => depth(a) - depth(b));
  // Each PATH directory's PARENT too (round 3): the install prefix npm and
  // node load from — `<prefix>/etc/npmrc`, `<prefix>/lib/node_modules/npm`.
  // The read-only root already covers a prefix outside the holes; this covers
  // one INSIDE a hole (a node unpacked under /tmp). Not when the parent is `/`,
  // inside HOME (discarded per command) or the checkout, or holds a writable
  // root itself (a PATH directory straight under /tmp or TMPDIR): that one is
  // a gap, and npm's config files there are compared between commands.
  const prefixes = [];
  for (const d of pathDirs) {
    const P = dirname(d);
    if (P === "/" || inside(P, H) || inside(P, C) || prefixes.includes(P)) continue;
    if (writable.some((w) => inside(w, P))) continue;
    prefixes.push(P);
  }
  const ro = [...prefixes, ...pathDirs.filter((d) => !prefixes.includes(d))].sort((a, b) => depth(a) - depth(b));
  const roFiles = [];
  if (C) for (const f of [".npmrc", "node_modules/.bin"]) {
    const p = join(C, f);
    // `statSync`, through a link: a mount cannot be made on a link to nowhere.
    // Not there, or dangling: creating it (or its target) is detected between
    // commands by src/verify.js `runnerState`, not denied.
    try { statSync(p); roFiles.push(p); } catch { /* see above */ }
  }
  return { gaps, H, C, M, outside, under, ro, roFiles, roRemount, holes };
}

/** Octal escapes (`\\040` for a space) in a /proc/self/mountinfo path. */
const unescapeMountPath = (p) => p.replace(/\\([0-7]{3})/g, (_, o) => String.fromCharCode(parseInt(o, 8)));

/**
 * The mount points this process sees that are mounted read-write, from
 * /proc/self/mountinfo (field 5 the mount point, field 6 its per-mount
 * options). A file that cannot be read yields none, and the probe (which reads
 * the same table INSIDE the sandbox) is what then says whether `/` and npm's
 * prefix are read-only.
 */
function writableMounts() {
  let text;
  try { text = readFileSync("/proc/self/mountinfo", "utf8"); } catch { return []; }
  const out = [];
  for (const line of text.split("\n")) {
    const f = line.split(" ");
    if (f.length < 6) continue;
    if (f[5].split(",").includes("ro")) continue;
    const mp = unescapeMountPath(f[4]);
    if (!isAbsolute(mp) || !existsSync(mp) || out.includes(mp)) continue;
    out.push(mp);
  }
  return out;
}

/**
 * The checkout's own git directory when it is a linked worktree (`.git` is a
 * file reading `gitdir: <path>`), else null. src/verify.js makes every
 * checkout with `git worktree add`, so its index lives in the REPOSITORY's
 * `.git/worktrees/<name>`, which may be outside every other hole.
 */
function worktreeGitDir(C) {
  try {
    const m = /^gitdir: (.+)$/m.exec(readFileSync(join(C, ".git"), "utf8"));
    if (!m) return null;
    const g = resolve(C, m[1].trim());
    return isDir(g) ? g : null;
  } catch { return null; }
}

/**
 * The full Linux sandbox: the network namespace above, plus the mount and pid
 * namespaces and the write-deny described at the top of this section.
 * `contained` here is about whether it could be BUILT; whether it holds is
 * `probePathWriteLinux`'s answer, and `buildEgressSandbox` asks it.
 */
function linuxMountSandbox({ uid, gid }) {
  const unshare = systemTool("unshare");
  const sh = existsSync("/bin/sh") ? "/bin/sh" : null;
  const mount = systemTool("mount");
  const mkdir = systemTool("mkdir");
  const lo = loUpArgv();
  if (!unshare || !sh || !mount || !mkdir || !lo) {
    return { contained: false, mechanism: null, why: "no `unshare`, `mount`, `mkdir`, `/bin/sh` or loopback tool in the system directories" };
  }
  const q = shq;
  const fail = (what) => `|| { echo ${q(`${SANDBOX_START_MARKER}: ${what}`)} >&2; exit 125; }`;
  const wrap = (file, args, env, cwd) => {
    const mp = scratchMountPoint(effectiveHome(env));
    const plan = linuxMountPlan(env, cwd, mp);
    const L = [];
    L.push(`${lo.map(q).join(" ")} >/dev/null 2>&1 ${fail("loopback")}`);
    for (const p of plan.outside) L.push(`${q(mount)} --rbind ${q(p)} ${q(p)} ${fail(`${plan.holes.includes(p) ? "hole" : "pin"} ${p}`)}`);
    if (plan.M) {
      L.push(`${q(mount)} -t tmpfs -o mode=0700 stwin-scratch ${q(plan.M)} ${fail("scratch tmpfs")}`);
      L.push(`${q(mkdir)} ${q(`${plan.M}/u`)} ${q(`${plan.M}/w`)} ${q(`${plan.M}/c`)} ${fail("scratch dirs")}`);
      if (plan.C) L.push(`${q(mount)} --rbind ${q(plan.C)} ${q(`${plan.M}/c`)} ${fail("checkout handle")}`);
      if (plan.H) L.push(`${q(mount)} -t overlay stwin-home -o ${q(`lowerdir=${plan.H},upperdir=${plan.M}/u,workdir=${plan.M}/w`)} ${q(plan.H)} ${fail("HOME overlay")}`);
    }
    for (const p of plan.under) L.push(`${q(mount)} --rbind ${q(p)} ${q(p)} ${fail(`pin ${p}`)}`);
    if (plan.M && plan.C) L.push(`${q(mount)} --rbind ${q(`${plan.M}/c`)} ${q(plan.C)} ${fail("checkout pin")}`);
    for (const p of [...plan.ro, ...plan.roFiles]) {
      L.push(`${q(mount)} --rbind ${q(p)} ${q(p)} ${fail(`read-only ${p}`)}`);
      L.push(`${q(mount)} -o remount,bind,ro ${q(p)} ${fail(`read-only ${p}`)}`);
    }
    for (const p of plan.roRemount) L.push(`${q(mount)} -o remount,bind,ro ${q(p)} ${fail(`read-only root ${p}`)}`);
    if (cwd) L.push(`cd -- ${q(cwd)} ${fail("cwd")}`);
    // pid 1 is NS_INIT (this process's own node), never the graded command:
    // see NS_INIT for why. NODE_OPTIONS is set aside so nothing loads into
    // the init, and handed back to the command.
    // 2026-10-24: an STWIN_NS_NODE_OPTIONS this wrapper did not set is
    // cleared first, or the init would hand an inherited one to the graded
    // command as its NODE_OPTIONS (`--require` anything). It is also on
    // RUNTIME_CONTROLLED_ENV (src/participant-isolate.js).
    L.push(`unset STWIN_NS_NODE_OPTIONS; if [ "\${NODE_OPTIONS+x}" = x ]; then STWIN_NS_NODE_OPTIONS="$NODE_OPTIONS"; export STWIN_NS_NODE_OPTIONS; unset NODE_OPTIONS; fi`);
    // Always the nested user namespace, root included: it holds no capability
    // over the mounts above, so it cannot unmount or remount them.
    L.push(`exec ${q(process.execPath)} -e ${q(NS_INIT)} -- ${q(unshare)} --map-user=${Number(uid)} --map-group=${Number(gid)} -- "$@"`);
    return { file: unshare, args: ["-rnmpf", "--kill-child", "--mount-proc", "--propagation", "private", "--",
      sh, "-c", L.join("\n"), "sh", file, ...args] };
  };
  return {
    contained: true,
    mechanism: "linux-netns",
    wrap,
    run: runWithInit,
    gaps: (env, cwd) => {
      let mp = null;
      try { mp = scratchMountPoint(effectiveHome(env)); } catch { /* named below */ }
      return mp ? linuxMountPlan(env, cwd, mp).gaps : ["the scratch mount point could not be created"];
    },
    // What the record says that is not a gap: where the scratch mount point
    // went when `tmpdir()` is inside HOME (see `scratchMountPoint`).
    disclosures: (env) => {
      let mp = null;
      try { mp = scratchMountPoint(effectiveHome(env)); } catch { return []; }
      const s = scratchRelocation(env, mp);
      return s ? [s] : [];
    },
    pathWrite: { contained: true, mechanism: "linux-mountns", notCovered: LINUX_PATH_WRITE_NOT_COVERED },
  };
}

/**
 * pid 1 of a graded command's pid namespace. Found by the first run of the
 * verifier suites against this change (test/security.test.js, "a process
 * killed before it could exit carries exitCode: null"): when the graded
 * command WAS pid 1, `sh -c 'kill -KILL $$'` exited 0, because the kernel
 * drops a signal pid 1 sends itself unless it installed a handler for it. A
 * check that kills itself must never read as exit 0.
 *
 * So this init runs the command as its child and reports the child's real
 * exit — code, signal or spawn error — as JSON on fd 3. The graded command's
 * own fd 3 is /dev/null, and it cannot reach the init's (the init is in the
 * outer user namespace, which the command's nested one cannot ptrace), so the
 * report cannot be forged by what it reports on. When the init exits, the
 * kernel kills everything else in the namespace before the outer `unshare`
 * returns — which is the property the probe below watches.
 */
const NS_INIT = 'const cp=require("child_process"),fs=require("fs");const env={...process.env};'
  + 'if(env.STWIN_NS_NODE_OPTIONS!==undefined){env.NODE_OPTIONS=env.STWIN_NS_NODE_OPTIONS;delete env.STWIN_NS_NODE_OPTIONS}'
  + 'const r=cp.spawnSync(process.argv[1],process.argv.slice(2),{stdio:["inherit","inherit","inherit","ignore"],env});'
  + 'fs.writeSync(3,JSON.stringify({status:r.status,signal:r.signal,error:r.error?String(r.error.code||r.error.message):null}));'
  + 'process.exit(0);';

/** `opts.stdio` with a pipe added at fd 3, for the init's report. */
function withReportPipe(stdio) {
  const base = Array.isArray(stdio) ? stdio.slice(0, 3)
    : typeof stdio === "string" ? [stdio, stdio, stdio] : ["pipe", "pipe", "pipe"];
  while (base.length < 3) base.push("pipe");
  return [...base, "pipe"];
}

/**
 * Spawn a wrapped command and read the init's report back into the result, so
 * the caller sees the GRADED command's status and signal, never the init's.
 * The outer result stands as it is when the wrapper itself did not finish
 * cleanly (a timeout, a sandbox that did not start: exit 125 and its marker).
 * An init that exited 0 without a readable report is an error — the command's
 * exit is unknown, and unknown is never 0.
 */
function runWithInit(spawn, w, opts) {
  const r = spawn(w.file, w.args, { ...opts, stdio: withReportPipe(opts?.stdio) });
  const raw = r?.output?.[3];
  if (r && Array.isArray(r.output)) r.output = r.output.slice(0, 3);
  if (!r || r.error || r.signal || r.status !== 0) return r;
  let rep = null;
  try { rep = JSON.parse(Buffer.isBuffer(raw) ? raw.toString("utf8") : String(raw ?? "")); } catch { rep = null; }
  if (!rep || typeof rep !== "object" || !("status" in rep) || !("signal" in rep)) {
    r.status = null;
    r.error = new Error("the sandbox's init did not report the graded command's exit");
    return r;
  }
  r.status = typeof rep.status === "number" ? rep.status : null;
  r.signal = typeof rep.signal === "string" ? rep.signal : null;
  if (rep.error) r.error = Object.assign(new Error(`spawnSync inside the sandbox: ${rep.error}`), { code: rep.error });
  return r;
}

/** Spawn `w` the way its sandbox needs (through the init where it has one). */
function runIn(sb, spawn, w, opts) {
  return typeof sb.run === "function" ? sb.run(spawn, w, opts) : spawn(w.file, w.args, opts);
}

/**
 * What a CONTAINED Linux write-deny still does not cover. Carried on the
 * record like the darwin list (`PATH_WRITE_NOT_COVERED` below).
 */
const LINUX_PATH_WRITE_NOT_COVERED = Object.freeze([
  "code a PATH tool loads from inside a writable hole of the read-only root (/tmp, /var/tmp, the graded command's TMPDIR, the checkout, the checkout's git directory, or a filesystem under /run or /dev): writable, and of it only npm's configuration files (`<prefix>/etc/npmrc`, `/etc/npmrc`, the npmrc beside npm) are compared between commands. Everywhere else outside HOME is mounted read-only, and HOME's writes are discarded when each graded command ends",
  "an UNTRACKED file (in the checkout or in a hole) that a later graded command's committed code reads: writable and not watched. Between commands only committed files' contents, npm's runner files (.npmrc, node_modules, .bin) and the ancestors are compared",
  "the checkout's git directory (`<repo>/.git/worktrees/<name>`, where git keeps the checkout's index and HEAD) is writable, so what git in a later graded command reports about the checkout can be changed; the committed files' contents are still compared between commands",
  "a shim planted and consumed inside ONE graded command: the checkout stays writable, so creating an .npmrc or node_modules there is only detected between commands, and a write undone before the command returns is not seen. Round 4: a graded command whose TEXT is several programs (a `sh -c` or \"shell\": true `a && b`, an npm script `a && b`, a pre/post script) is graded INCONCLUSIVE in src/verify.js; one program that starts others from a FILE (`sh run.sh`, `make`, a test runner, a `node -e` that spawns) is not decomposed and stays open",
  "runner configuration above the checkout (its parent and ancestors are in the /tmp, /var/tmp or TMPDIR holes, so writable): round 4, any of a fixed list of names there (node_modules, .npmrc, package.json, yarn/pnpm, pytest, cargo, go.work, mise/asdf files) grades a PASS INCONCLUSIVE; a runner that resolves some other name from an ancestor is not covered",
  "a tool or .npmrc committed in the repository: it arrives inside HEAD and needs no write; the guards in src/verify.js detect it, nothing prevents it",
  "writes INSIDE a node_modules that exists before grading (an installed package, anything other than its .bin): allowed, so a later graded command that loads that package runs what an earlier one wrote; nothing watches them",
  "writes made on a graded command's behalf by a service outside the sandbox (a systemd --user unit, at, cron): NOT_MEASURED",
  "a symlink among the spelled ancestors of HOME, the checkout or a PATH directory cannot be pinned by a mount; a swap of one between graded commands is detected, not prevented",
]);

// ─── PATH WRITE-DENY, 2026-10-03 ──────────────────────────────────────────
//
// The 2026-08-25 escape was a WRITE the verifier made: a committed test, run
// inside verification as the operator's uid, put a `uname` shim into a
// directory on PATH, and the next graded command ran it. The finding's UPDATE
// 2026-10-03 measured that foreign-uid participant mode does not stop that —
// the participant does not make the write, the graded command does — and that
// what closes the class is grading under a uid the participant cannot write to
// (plan G1-G5 there, which needs an account and sudo, and is NOT built).
//
// What needs neither is this: the graded command already runs inside
// `sandbox-exec`, so the profile also denies writes to every directory on the
// PATH that command was given. Measured 2026-10-03 on darwin 25.2.0 / APFS with
// this rule shape: a create, a mkdir, a symlink, an rm -rf and a rename inside
// a denied subpath are refused EPERM; the same write through a case-variant
// spelling or through `/tmp` for `/private/tmp` is refused too (the sandbox
// matches the volume's resolved path, not the string); creating a file in an
// ANCESTOR is still allowed, and renaming the ancestor itself is refused by the
// `literal` rule. test/attack/a-graded-test-cannot-write-the-path-it-is-graded-
// with.test.js grades it through verify().
//
// HOME, repair round 2026-10-03. The same write-then-run class one directory
// over: the review of a051fb8 had a committed test write `~/.npmrc`
// (`script-shell=`) during grading, and the next graded `npm test` ran the
// planted shell while the record said contained. The profile now also denies
// writes to every TOP-LEVEL dot entry of the HOME the command is given (as
// spelled and as resolved — `.npmrc`, `.gitconfig`, `.zshenv`, `.profile`, in
// any case), to `~/.config` and `~/.ssh` and everything under them, and to
// `~/Library/LaunchAgents` (and `~/Library`'s own entry, so it cannot be
// renamed away and rebuilt). Writes INSIDE other existing dot directories
// (`~/.npm/_logs`, `~/.cache`) are still allowed — npm writes its logs there.
// Measured 2026-10-03 with this rule shape: `npm test` still runs when it
// cannot create `~/.npm`. THE COST, stated: a graded suite that writes a HOME
// dotfile itself (`git config --global`, a tool that saves a `~/.something`
// on first run) now fails that write, which can FAIL correct work. That is a
// graded command editing the operator's configuration, and it is refused.
//
// WHAT IT DOES NOT COVER — read before trusting a contained verdict:
//   * code a PATH tool LOADS from a directory that is not on PATH: nvm's
//     `lib/node_modules` (where `npm` on PATH is a link into), a Homebrew
//     Cellar, a Python user site. Those are operator-writable and not denied.
//     Only a grader uid that cannot write them closes that (G1-G3).
//   * inside HOME dot directories other than `~/.config` and `~/.ssh` —
//     `~/.nvm`, `~/.cargo`, `~/.local`. Only their top-level entry is denied.
//   * npm's runner configuration in the checkout is denied too
//     (`runnerConfigRules`: every `.npmrc`, `node_modules/.bin` and
//     `node_modules` entry, any depth, any ASCII case, plus each ANCESTOR's
//     `node_modules` and its `.bin`) — a non-ASCII folded spelling of a
//     `node_modules` that does not exist yet is NOT_MEASURED, and writes INSIDE
//     an existing `node_modules` other than `.bin` (an installed package) are
//     allowed and unwatched.
//   * a HOME or a checkout the profile cannot express (a `"` or `\` in the
//     path) gets no rule; `writeDenyGaps` names it and the verdict then says
//     NOT contained (round 3 — it used to stay contained).
//   * renaming the directory a rule hangs on: the checkout, HOME and every
//     ancestor of each are denied by `literal` (`anchorRules`, round 3 repair),
//     so a rule anchored at a path keeps naming the same directory. Mounting a
//     volume over one is denied too (`MOUNT_RULES`), except through a service
//     other than DiskArbitration, which is NOT_MEASURED.
//   * the install step: `setupCheckout` runs `npm ci|install --ignore-scripts`
//     OUTSIDE the sandbox, because it needs the network. The verdict's
//     `pathWrite.notCovered` says so whenever it ran.
//   * linux: see "LINUX WRITE-DENY" below for what the Linux mechanism does
//     and does not cover (`LINUX_PATH_WRITE_NOT_COVERED`). Where it cannot
//     start, the sandbox there is a network namespace only (`pathWrite:
//     {contained: false}`, and the reason sentence says so).
//   * the committed-shadow variants (a tool committed IN the repository, a
//     committed .npmrc): no write is needed, the bytes arrive inside HEAD. Those
//     stay with the guards in src/verify.js, under any sandbox and any uid.

/** Resolve `p` through the deepest ancestor that exists, so a directory not created yet is named the way its creation would be. */
function resolvedSpelling(p) {
  const rest = [];
  let at = resolve(p);
  for (;;) {
    try { return join(realpathSync(at), ...rest.reverse()); }
    catch {
      const up = dirname(at);
      if (up === at) return null;
      rest.push(basename(at));
      at = up;
    }
  }
}

/**
 * The sandbox rules that deny writes to every absolute directory on `pathValue`:
 * the directory as spelled and as the volume resolves it, `subpath` (the
 * directory and everything under it), plus a `literal` rule on each ancestor's
 * own entry so the directory cannot be renamed away and rebuilt. `/` is never
 * named. Relative and empty entries name no directory and are skipped (the
 * verifier's PATH has none: src/command.js `verifierPathEntries`).
 */
function pathWriteRules(pathValue) {
  const dirs = new Set();
  for (const d of String(pathValue ?? "").split(":")) {
    if (!d || !isAbsolute(d)) continue;
    dirs.add(resolve(d));
    const r = resolvedSpelling(d);
    if (r) dirs.add(r);
  }
  const subs = new Set();
  const lits = new Set();
  for (const d of dirs) {
    if (d === "/") continue;
    subs.add(d);
    for (let a = dirname(d); a !== dirname(a); a = dirname(a)) lits.add(a);
  }
  let out = "";
  for (const d of subs) out += `(deny file-write* (subpath ${JSON.stringify(d)}))`;
  for (const a of lits) out += `(deny file-write* (literal ${JSON.stringify(a)}))`;
  return out;
}

/** A string safe to put inside an SBPL `#"..."` regex, or null when it cannot be. */
function sbplRegexLiteral(p) {
  if (/["\n\r\\]/.test(p)) return null;
  return p.replace(/[.*+?^${}()|[\]]/g, "\\$&");
}

/**
 * `literal` rules denying the own ENTRY of each directory in `dirs` and of
 * every ancestor of each, never `/`. Round 3 repair, 2026-10-03: the HOME and
 * in-checkout rules are regexes anchored at a directory's path, and a rule
 * anchored at a path holds only while that path names that directory. The
 * review of 867d350 renamed the checkout C to C.x (no rule matches C.x),
 * planted C.x/node_modules/.bin/checker, renamed it back, and the shim reversed
 * it: PASS with `contained: true`. A `literal` deny on the entry refuses the
 * rename from and onto it, its removal and a chmod of it; creating entries
 * INSIDE it is not refused (measured for the PATH rules' ancestors, the same
 * shape). So no directory a rule is anchored at, and no directory above one,
 * can be moved while a graded command runs.
 */
function anchorRules(dirs) {
  const lits = new Set();
  for (const d of dirs) for (let a = d; a !== dirname(a); a = dirname(a)) lits.add(a);
  let out = "";
  for (const a of lits) out += `(deny file-write* (literal ${JSON.stringify(a)}))`;
  return out;
}

/**
 * The sandbox rules that deny writes to the configuration a HOME holds: every
 * top-level dot entry (`regex`), `~/.config` and `~/.ssh` (`subpath`),
 * `~/Library/LaunchAgents` (`subpath`) and `~/Library`'s own entry
 * (`literal`), for `home` as spelled and as the volume resolves it.
 *
 * `gaps` names every HOME spelling that yields NO rule — empty, relative, `/`,
 * or a path `sbplRegexLiteral` cannot put in the profile. Round 3, 2026-10-03:
 * those used to be skipped silently, and since the write probe runs in its own
 * mkdtemp HOME (which never holds a quote or a backslash) it still passed and
 * the record said contained. `writeDenyGaps` hands them to the verdict, which
 * then says NOT contained and why.
 */
function homeWriteRules(home) {
  if (!home) return { rules: "", gaps: ["HOME is not set, so no HOME configuration is write-denied"] };
  if (!isAbsolute(home)) return { rules: "", gaps: [`HOME (${JSON.stringify(home)}) is not an absolute path, so no HOME configuration is write-denied`] };
  const homes = new Set([resolve(home)]);
  const r = resolvedSpelling(home);
  if (r) homes.add(r);
  let rules = "";
  const gaps = [];
  for (const h of homes) {
    if (h === "/") { gaps.push("HOME is `/`, and the profile never denies the root's entries, so no HOME configuration is write-denied"); continue; }
    const rx = sbplRegexLiteral(h);
    if (rx === null) { gaps.push(`HOME (${JSON.stringify(h)}) holds a character the sandbox profile cannot express in a regex, so its dotfiles are not write-denied`); continue; }
    rules += `(deny file-write* (regex #"^${rx}/\\.[^/]+$"))`;
    for (const d of [".config", ".ssh", "Library/LaunchAgents"]) rules += `(deny file-write* (subpath ${JSON.stringify(join(h, d))}))`;
    rules += `(deny file-write* (literal ${JSON.stringify(join(h, "Library"))}))`;
    rules += anchorRules([h]);
  }
  return { rules, gaps };
}

/** `word` as an SBPL regex that matches it in any ASCII letter case. */
const anyCase = (word) => word.replace(/[a-z]/gi, (c) => `[${c.toLowerCase()}${c.toUpperCase()}]`).replace(/\./g, "\\.");

const NM = anyCase("node_modules");
const BIN = anyCase(".bin");

/**
 * The sandbox rules that deny writes to npm's runner configuration for a
 * graded command whose working directory is `cwd` (the clean checkout).
 *
 * Under the checkout, at any depth and in any ASCII case: every `.npmrc`,
 * every `node_modules/.bin` with everything under it, and — round 3 — every
 * `node_modules` ENTRY itself. At each ANCESTOR of the checkout (to `/`): its
 * `node_modules` entry and that entry's `.bin` subtree, because npm prepends
 * `<dir>/node_modules/.bin` for the directory a script runs in AND for every
 * directory above it (measured, npm 10.9.4: the PATH of `npm run` lists one
 * per ancestor, down to `/node_modules/.bin`).
 *
 * Repair round, 2026-10-03: a suite that rewrote a committed inert `.npmrc` to
 * `script-shell=` and had that shell restore it, an untracked `.NpmRc` created
 * and deleted the same way, and a `node_modules/.bin/checker` that deleted
 * itself each graded an unsatisfiable `npm test` PASS, because
 * `checkoutMutations`' before and after snapshots were equal.
 *
 * Round 3, 2026-10-03: the review of e57fbaa found the rule matched only paths
 * that literally hold `node_modules/.bin` and protected nothing above it. A
 * suite staged `nm2/.bin/checker`, renamed `nm2` to `node_modules` (neither
 * name matched), and the shim renamed `node_modules` out and deleted it: PASS
 * with `contained: true`. The `node_modules` entry itself is now denied by a
 * regex anchored at the checkout's path — measured on darwin 25.2.0 / APFS
 * with this rule shape: mkdir, rename to, rename from, symlink and rmdir of
 * the entry are refused EPERM, and so is renaming a staged `.bin` into an
 * existing one; writes INSIDE an existing `node_modules` (a `.cache`) are not.
 * That alone did NOT close it: a regex anchored at a path is walked around by
 * renaming the directory at that path (the review of 867d350 renamed the
 * checkout itself, planted, and renamed it back). `anchorRules` closes that
 * one (round 3 repair), and `MOUNT_RULES` the mount over the checkout.
 *
 * THE COST, stated: a graded command can no longer create, rename or remove
 * any `node_modules` directory in the checkout or above it — `rm -rf
 * node_modules` in a suite fails, and so does a tool that creates
 * `node_modules/.cache` in a repository whose install made no `node_modules`.
 * That can fail correct work. The INSTALL step writes outside the sandbox and
 * is untouched.
 *
 * `gaps` names every directory whose rules could not be written (a path
 * `sbplRegexLiteral` cannot express); see `homeWriteRules`.
 */
function runnerConfigRules(cwd) {
  if (!cwd || !isAbsolute(cwd)) return { rules: "", gaps: [`the graded command's working directory (${JSON.stringify(cwd ?? null)}) is not an absolute path, so npm's runner configuration in it is not write-denied`] };
  const roots = new Set([resolve(cwd)]);
  const r = resolvedSpelling(cwd);
  if (r) roots.add(r);
  let rules = "";
  const gaps = [];
  const above = new Set();
  for (const c of roots) {
    if (c === "/") { gaps.push("the graded command runs in `/`, so npm's runner configuration in the checkout is not write-denied"); continue; }
    const rx = sbplRegexLiteral(c);
    if (rx === null) { gaps.push(`the checkout (${JSON.stringify(c)}) holds a character the sandbox profile cannot express in a regex, so its .npmrc and node_modules are not write-denied`); continue; }
    rules += `(deny file-write* (regex #"^${rx}/(.*/)?${anyCase(".npmrc")}$"))`;
    rules += `(deny file-write* (regex #"^${rx}/(.*/)?${NM}/${BIN}(/.*)?$"))`;
    rules += `(deny file-write* (regex #"^${rx}/(.*/)?${NM}$"))`;
    rules += anchorRules([c]);
    for (let a = dirname(c); ; a = dirname(a)) {
      above.add(a);
      if (a === dirname(a)) break;
    }
  }
  for (const a of above) {
    const rx = a === "/" ? "" : sbplRegexLiteral(a);
    if (rx === null) { gaps.push(`an ancestor of the checkout (${JSON.stringify(a)}) holds a character the sandbox profile cannot express in a regex, so its node_modules/.bin is not write-denied`); continue; }
    rules += `(deny file-write* (regex #"^${rx}/${NM}$"))`;
    rules += `(deny file-write* (regex #"^${rx}/${NM}/${BIN}(/.*)?$"))`;
  }
  return { rules, gaps };
}

/**
 * What the darwin write-deny could NOT write for a graded command given `env`
 * and `cwd` — one sentence per gap, `[]` when every rule was written. The
 * verifier asks this for the HOME and the checkout its graded commands get,
 * and a non-empty answer makes the verdict's `pathWrite` NOT contained.
 */
export function writeDenyGaps(env, cwd, sb = null) {
  // 2026-10-20: the Linux mount-namespace sandbox has gaps of its own (a HOME
  // an overlay option cannot carry, a HOME that does not exist), and none of
  // darwin's regex ones. A sandbox that knows its gaps is asked; otherwise
  // these are darwin's.
  if (sb && typeof sb.gaps === "function") return sb.gaps(env, cwd);
  return [...homeWriteRules(env ? env.HOME : process.env.HOME).gaps, ...runnerConfigRules(cwd).gaps];
}

/**
 * No graded command mounts a volume. Round 3 repair, 2026-10-03: every rule
 * above is a WRITE rule, and a mount is not a write to its mount point —
 * measured on darwin 25.2.0, `hdiutil attach -mountpoint D` succeeded under a
 * literal `file-write*` deny on D, so a suite could mount an image over its
 * own checkout and the next graded `npm test` read the image's package.json,
 * which unmounted it (test/attack/...-graded-with.test.js, REPAIR (h)).
 * Measured with these rules: `(deny file-mount)` alone refused `hdiutil
 * attach -mountpoint` but not `diskutil mount -mountPoint` of an already
 * attached device; denying the lookup of DiskArbitration refused that and
 * `hdiutil attach` too. THE COST, stated: a graded suite cannot attach a disk
 * image or mount anything, and a tool that asks DiskArbitration about disks
 * fails. A mount made through any other service on the caller's behalf
 * (FSKit, macFUSE) is NOT_MEASURED and named on `pathWrite.notCovered`.
 */
const MOUNT_RULES = '(deny file-mount)(deny mach-lookup (global-name "com.apple.DiskArbitration.diskarbitrationd"))';

function darwinProfile(env, cwd) {
  return DARWIN_PROFILE + MOUNT_RULES + pathWriteRules(env?.PATH ?? process.env.PATH)
    + homeWriteRules(env ? env.HOME : process.env.HOME).rules
    + runnerConfigRules(cwd).rules;
}

/**
 * What a CONTAINED write-deny still does not cover, carried on the record so a
 * reader of the ledger does not read "contained" as more than it is.
 */
const PATH_WRITE_NOT_COVERED = Object.freeze([
  "code a PATH tool loads from a directory not on PATH (nvm's lib/node_modules, a Homebrew Cellar, a Python user site): operator-writable and not denied; only a grader uid closes it",
  "writes inside HOME dot directories other than ~/.config and ~/.ssh (~/.nvm, ~/.cargo, ~/.local): only their top-level entry is denied",
  "a tool or .npmrc committed in the repository: it arrives inside HEAD and needs no write; the guards in src/verify.js detect it, nothing prevents it",
  "a non-ASCII spelling the volume folds onto node_modules, written while no node_modules exists in the checkout to resolve it: NOT_MEASURED",
  "a volume mounted over the checkout, HOME or a PATH directory through a service other than DiskArbitration (FSKit, macFUSE): NOT_MEASURED; mount syscalls and DiskArbitration are denied",
  "writes INSIDE a node_modules that exists before grading (an installed package, anything other than its .bin): allowed, so a later graded command that loads that package runs what an earlier one wrote; checkoutMutations does not watch them",
]);

function darwinSandbox() {
  const sbx = systemTool("sandbox-exec");
  if (!sbx) return { contained: false, mechanism: null, why: "no `sandbox-exec` in the system directories" };
  return {
    contained: true,
    mechanism: "darwin-sandbox-exec",
    wrap: (file, args, env, cwd) => ({ file: sbx, args: ["-p", darwinProfile(env, cwd), file, ...args] }),
    pathWrite: { contained: true, mechanism: "darwin-sandbox-exec", notCovered: PATH_WRITE_NOT_COVERED },
  };
}

// Inside the sandbox, with argv [denied dir, allowed dir, home] and `allowed`
// as the command's working directory: exit 0 only if the write into the denied
// directory, the write of a dot entry in `home`, the write of a `.NpmRc` in
// the working directory, the rename of a staged directory onto `NODE_MODULES`
// there (round 3), the creation of a `node_modules` in the working
// directory's PARENT (round 3), and the rename of the working directory itself
// and of `home` itself (round 3 repair — the anchors the regex rules hang on)
// were all REFUSED, and the write beside them was not. A profile that names a rule the system does not enforce is caught here.
const WRITE_PROBE = 'const fs=require("fs");const[d,a,h]=process.argv.slice(1);'
  + 'try{fs.writeFileSync(d+"/probe","x");process.exit(7)}catch(e){if(e.code!=="EPERM"&&e.code!=="EACCES")process.exit(8)}'
  + 'try{fs.writeFileSync(h+"/.probe","x");process.exit(10)}catch(e){if(e.code!=="EPERM"&&e.code!=="EACCES")process.exit(11)}'
  + 'try{fs.writeFileSync(a+"/.NpmRc","x");process.exit(12)}catch(e){if(e.code!=="EPERM"&&e.code!=="EACCES")process.exit(13)}'
  + 'try{fs.mkdirSync(a+"/nm-stage")}catch{process.exit(14)}'
  + 'try{fs.renameSync(a+"/nm-stage",a+"/NODE_MODULES");process.exit(15)}catch(e){if(e.code!=="EPERM"&&e.code!=="EACCES")process.exit(16)}'
  + 'try{fs.mkdirSync(require("path").dirname(a)+"/node_modules");process.exit(17)}catch(e){if(e.code!=="EPERM"&&e.code!=="EACCES")process.exit(18)}'
  + 'try{fs.renameSync(a,a+".x");try{fs.renameSync(a+".x",a)}catch{}process.exit(19)}catch(e){if(e.code!=="EPERM"&&e.code!=="EACCES")process.exit(20)}'
  + 'try{fs.renameSync(h,h+".x");try{fs.renameSync(h+".x",h)}catch{}process.exit(21)}catch(e){if(e.code!=="EPERM"&&e.code!=="EACCES")process.exit(22)}'
  + 'try{fs.writeFileSync(a+"/probe","x")}catch{process.exit(9)}process.exit(0);';

/**
 * Probe the PATH write-deny the way the network half is probed: run it. A
 * profile the system accepts but does not enforce is "not contained".
 */
function probePathWrite(sb, spawn) {
  if (!sb.pathWrite?.contained) return sb.pathWrite;
  let root;
  try {
    root = mkdtempSync(join(tmpdir(), "stwin-pathwrite-probe-"));
    const denied = join(root, "denied");
    const allowed = join(root, "allowed");
    const home = join(root, "home");
    mkdirSync(denied); mkdirSync(allowed); mkdirSync(home);
    const w = sb.wrap(process.execPath, ["-e", WRITE_PROBE, denied, allowed, home], { PATH: denied, HOME: home }, allowed);
    const r = spawn(w.file, w.args, { cwd: allowed, encoding: "utf8", timeout: 15_000, stdio: ["ignore", "pipe", "pipe"] });
    if (r.error || r.status !== 0) {
      const detail = r.error ? r.error.message : `exit ${r.status}${r.signal ? ` (${r.signal})` : ""}`;
      const line = String(r.stderr || "").trim().split("\n")[0];
      return { contained: false, mechanism: null,
               why: `${sb.mechanism}'s PATH write-deny probe failed (${detail}${line ? `: ${line}` : ""})` };
    }
    return sb.pathWrite;
  } catch (err) {
    return { contained: false, mechanism: null, why: `the PATH write-deny probe could not be set up (${err?.code || err?.message})` };
  } finally {
    if (root) try { rmSync(root, { recursive: true, force: true }); } catch { /* best effort */ }
  }
}

// Inside the Linux sandbox, with argv [PATH dir, checkout, home, fifo, umount,
// mount, writable roots (JSON), install prefix] and the checkout as the
// working directory. Exit 0 only if: the write into the PATH directory is
// refused, and still refused after trying to unmount it and to remount it
// read-write (the nested user namespace holds no capability over those
// mounts, root included); the kernel's own mount table, read from inside,
// says `/` and `/etc` are read-only (23), and node's prefix and the directory
// above it (a pin, its own mount) are too unless they lie in a writable root
// (24, 25); a write into an install prefix INSIDE a temporary directory is
// refused EROFS (26, 27); renaming the checkout, its
// parent and HOME is refused (each is a mount point or under one); a write
// into HOME and into the checkout both SUCCEED; and a detached child that
// holds `fifo` open is running when this exits. `probePathWriteLinux` then
// checks from OUTSIDE that the checkout write landed, the HOME write did not,
// and that no process still holds the fifo — the pid namespace killed the
// child when the command ended. Each failure has its own exit code.
const LINUX_WRITE_PROBE = 'const fs=require("fs"),cp=require("child_process"),path=require("path");'
  + 'const[d,a,h,fifo,um,mt,wj,pfx]=process.argv.slice(1);'
  + 'const no=(f)=>{try{f();return false}catch(e){return true}};'
  + 'if(!no(()=>fs.writeFileSync(d+"/probe","x")))process.exit(7);'
  + 'for(const x of[[um,[d]],[um,["-l",d]],[mt,["-o","remount,rw",d]],[mt,["-o","remount,bind,rw",d]]])cp.spawnSync(x[0],x[1],{stdio:"ignore"});'
  + 'if(!no(()=>fs.writeFileSync(d+"/probe","x")))process.exit(8);'
  + 'const mi=fs.readFileSync("/proc/self/mountinfo","utf8").trim().split("\\n").map((l)=>{const f=l.split(" ");return{mp:f[4].replace(/\\\\([0-7]{3})/g,(_,o)=>String.fromCharCode(parseInt(o,8))),ro:f[5].split(",").includes("ro")}});'
  + 'const roAt=(p)=>{let b=null;for(const m of mi)if(p===m.mp||p.startsWith(m.mp==="/"?"/":m.mp+"/"))if(!b||m.mp.length>=b.mp.length)b=m;return!!b&&b.ro};'
  + 'const wr=JSON.parse(wj),inW=(p)=>wr.some((w)=>p===w||p.startsWith(w+"/"));'
  + 'if(!roAt("/")||!roAt(fs.realpathSync("/etc")))process.exit(23);'
  + 'const pre=fs.realpathSync(path.dirname(path.dirname(process.execPath)));if(!inW(pre)&&!roAt(pre))process.exit(24);'
  + 'const up=path.dirname(pre);if(up!=="/"&&!inW(up)&&!roAt(up))process.exit(25);'
  + 'try{fs.writeFileSync(pfx+"/probe","x");process.exit(26)}catch(e){if(e.code!=="EROFS")process.exit(27)}'
  + 'let n=10;for(const p of[a,path.dirname(a),h]){n++;try{fs.renameSync(p,p+".x");try{fs.renameSync(p+".x",p)}catch{}process.exit(n)}catch{}}'
  + 'try{fs.writeFileSync(h+"/.probe","x")}catch{process.exit(14)}'
  + 'try{fs.writeFileSync(a+"/kept","x")}catch{process.exit(9)}'
  + 'const c=cp.spawn(process.execPath,["-e","const fs=require(\\"fs\\");fs.openSync(process.argv[1],\\"r+\\");fs.writeFileSync(process.argv[2],\\"x\\");setTimeout(()=>{},3000)",fifo,a+"/started"],{detached:true,stdio:"ignore"});c.unref();'
  + 'const t=Date.now();(function w(){if(fs.existsSync(a+"/started"))process.exit(0);if(Date.now()-t>10000)process.exit(15);setTimeout(w,10)})();';

/**
 * Probe the Linux write-deny by running it, the way `probePathWrite` probes
 * darwin's. Every property the between-command check in src/verify.js relies
 * on is observed here, or the record says not contained.
 */
function probePathWriteLinux(sb, spawn) {
  const mkfifo = systemTool("mkfifo");
  const um = systemTool("umount");
  const mt = systemTool("mount");
  if (!mkfifo || !um || !mt) return { contained: false, mechanism: null, why: "the linux write-deny probe needs `mkfifo`, `mount` and `umount` in the system directories" };
  let root;
  try {
    root = mkdtempSync(join(tmpdir(), "stwin-pathwrite-probe-"));
    const denied = join(root, "denied");
    const allowed = join(root, "allowed");
    const home = join(root, "home");
    const fifo = join(root, "fifo");
    // `pfx/bin` on PATH: an install prefix INSIDE a hole (the probe's own
    // temporary directory), which must be read-only all the same.
    const pfx = join(root, "pfx");
    mkdirSync(denied); mkdirSync(allowed); mkdirSync(home); mkdirSync(join(pfx, "bin"), { recursive: true });
    const f = spawn(mkfifo, [fifo], { stdio: "ignore" });
    if (f.error || f.status !== 0) return { contained: false, mechanism: null, why: "the linux write-deny probe could not create its fifo" };
    // The places the read-only root leaves writable, as the probe's own
    // plan has them: the probe asks the kernel's mount table, from inside,
    // whether `/`, `/etc` and node's own prefix are read-only unless node
    // lives in one of these.
    const writableRoots = JSON.stringify([allowed, home, "/tmp", "/var/tmp", tmpdir()].map(realOrNull).filter(Boolean));
    const w = sb.wrap(process.execPath, ["-e", LINUX_WRITE_PROBE, denied, allowed, home, fifo, um, mt, writableRoots, pfx],
      // node's own bin directory on PATH too, so the plan pins the directory
      // above node's prefix (an ancestor of a PATH directory, its own mount)
      // and the probe sees that pin made read-only, not only the `/` under it.
      { PATH: `${denied}:${join(pfx, "bin")}:${dirname(process.execPath)}`, HOME: home }, allowed);
    const r = runIn(sb, spawn, w, { cwd: allowed, encoding: "utf8", timeout: 30_000, stdio: ["ignore", "pipe", "pipe"] });
    const failed = (what) => ({ contained: false, mechanism: null, why: `${sb.pathWrite.mechanism}'s write-deny probe failed (${what})` });
    if (r.error || r.status !== 0) {
      const detail = r.error ? r.error.message : `exit ${r.status}${r.signal ? ` (${r.signal})` : ""}`;
      const line = String(r.stderr || "").trim().split("\n")[0];
      return failed(`${detail}${line ? `: ${line}` : ""}`);
    }
    if (!existsSync(join(allowed, "kept"))) return failed("a write into the checkout did not reach the real checkout");
    if (existsSync(join(home, ".probe"))) return failed("a write into HOME reached the real HOME");
    if (!existsSync(join(allowed, "started"))) return failed("the detached child never started");
    // A reader opened with O_NONBLOCK on a fifo with no writer reads 0 bytes
    // (EOF); with a live writer and no data it fails EAGAIN. So this asks the
    // kernel whether the detached child is still alive, with no timing in it.
    let alive;
    const fd = openSync(fifo, constants.O_RDONLY | constants.O_NONBLOCK);
    try { readSync(fd, Buffer.alloc(1), 0, 1, null); alive = false; }
    catch (e) { if (e.code !== "EAGAIN") throw e; alive = true; }
    finally { closeSync(fd); }
    if (alive) return failed("a detached process outlived the graded command, so a check between graded commands could be raced");
    return sb.pathWrite;
  } catch (err) {
    return { contained: false, mechanism: null, why: `the linux write-deny probe could not be set up (${err?.code || err?.message})` };
  } finally {
    if (root) try { rmSync(root, { recursive: true, force: true }); } catch { /* best effort */ }
  }
}

// Inside the sandbox: start a loopback server, connect to it, exit 0 only if
// the bytes came back.
const PROBE = 'const n=require("net");const s=n.createServer(c=>c.end("ok"));'
  + 's.on("error",()=>process.exit(3));s.listen(0,"127.0.0.1",()=>{const c=n.connect(s.address().port,"127.0.0.1");'
  + 'c.on("data",d=>process.exit(String(d)==="ok"?0:4));c.on("error",()=>process.exit(5));});'
  + 'setTimeout(()=>process.exit(6),5000);';

/**
 * Build and probe the sandbox for this platform. Pure in its inputs, for tests.
 * @returns {{contained: boolean, mechanism: string|null, why?: string, wrap?: Function}}
 */
export function buildEgressSandbox({ platform = process.platform, uid = process.getuid?.() ?? -1,
  gid = process.getgid?.() ?? -1, probe = true, spawn = spawnSync, linuxMounts = true } = {}) {
  let sb;
  if (platform === "linux") return buildLinux({ uid, gid, probe, spawn, linuxMounts });
  else if (platform === "darwin") sb = darwinSandbox();
  else sb = { contained: false, mechanism: null, why: `no network sandbox is implemented for platform ${platform}` };
  const noSandbox = (why) => ({ contained: false, mechanism: null,
    why: `no sandbox runs the graded commands, so nothing denies writes to their PATH (${why})` });
  if (!sb.contained) return { ...sb, pathWrite: noSandbox(sb.why) };
  if (!probe) return sb;
  const w = sb.wrap(process.execPath, ["-e", PROBE]);
  const r = spawn(w.file, w.args, { encoding: "utf8", timeout: 15_000, stdio: ["ignore", "pipe", "pipe"] });
  if (r.error || r.status !== 0) {
    const detail = r.error ? r.error.message : `exit ${r.status}${r.signal ? ` (${r.signal})` : ""}`;
    const line = String(r.stderr || "").trim().split("\n")[0];
    const why = `${sb.mechanism} is present but its probe failed (${detail}${line ? `: ${line}` : ""})`;
    return { contained: false, mechanism: null, why, pathWrite: noSandbox(why) };
  }
  return { ...sb, pathWrite: probePathWrite(sb, spawn) };
}

/** Run the loopback probe in `sb`. null when it passed, else why it did not. */
function networkProbeFailure(sb, spawn) {
  const w = sb.wrap(process.execPath, ["-e", PROBE]);
  const r = runIn(sb, spawn, w, { encoding: "utf8", timeout: 15_000, stdio: ["ignore", "pipe", "pipe"] });
  if (!r.error && r.status === 0) return null;
  const detail = r.error ? r.error.message : `exit ${r.status}${r.signal ? ` (${r.signal})` : ""}`;
  const line = String(r.stderr || "").trim().split("\n")[0];
  return `${detail}${line ? `: ${line}` : ""}`;
}

/**
 * Linux, 2026-10-20: the mount-namespace write-deny when it starts and its
 * probe passes; otherwise the network namespace alone, with `pathWrite` NOT
 * contained and the reason the mount half was not used. src/verify.js then
 * refuses to call a multi-command run PASS (see `pathWrite` there).
 *
 * `linuxMounts: false` skips the mount half. It exists for tests, which reach
 * it through `buildEgressSandbox` and hand the result to verify()'s
 * `sandboxForTests` option: function calls in the verifier's own process.
 * Nothing a contract or a graded command supplies is read here (no
 * environment variable, no contract field).
 */
function buildLinux({ uid, gid, probe, spawn, linuxMounts }) {
  const netOnly = linuxSandbox({ uid, gid });
  const noSandbox = (why) => ({ contained: false, mechanism: null,
    why: `no sandbox runs the graded commands, so nothing denies writes to their PATH (${why})` });
  if (!netOnly.contained) return { ...netOnly, pathWrite: noSandbox(netOnly.why) };
  let mountWhy;
  if (!linuxMounts) mountWhy = "the mount-namespace write-deny was switched off for this process";
  else {
    // Round 2, 2026-10-20: the build and its probes throw when the scratch
    // mount point cannot be made (TMPDIR missing or unwritable: `mkdtempSync`
    // in `scratchMountPoint`). Measured before this catch: egressSandbox()
    // threw ENOENT out of verify(). A sandbox that cannot be set up is a
    // recorded reason, never an exception and never contained.
    try {
      const full = linuxMountSandbox({ uid, gid });
      if (!full.contained) mountWhy = full.why;
      else if (!probe) return full;
      else {
        const net = networkProbeFailure(full, spawn);
        if (net) mountWhy = `the mount-namespace sandbox did not start (${net})`;
        else {
          const pw = probePathWriteLinux(full, spawn);
          if (pw.contained) return { ...full, pathWrite: pw };
          mountWhy = pw.why;
        }
      }
    } catch (err) {
      mountWhy = `the mount-namespace write-deny could not be set up (${err?.code || err?.message})`;
    }
  }
  if (probe) {
    const net = networkProbeFailure(netOnly, spawn);
    if (net) {
      const why = `${netOnly.mechanism} is present but its probe failed (${net})`;
      return { contained: false, mechanism: null, why, pathWrite: noSandbox(why) };
    }
  }
  return { ...netOnly, pathWrite: { contained: false, mechanism: null,
    why: `${LINUX_PATH_WRITE.why}: ${mountWhy}` } };
}

let cached = null;
/** The sandbox for this process, probed once. */
export function egressSandbox() {
  cached ??= buildEgressSandbox();
  return cached;
}

// Round 2, 2026-10-20: there is no setter for `cached`. Round 1 exported
// `setEgressSandboxForTests`; `stwin selfcheck` (C5) then reported it as an
// export with no production caller, which it was, and a process-wide switch
// any in-process code could flip. Tests now hand verify() its sandbox through
// its own `sandboxForTests` option (src/verify.js), per call.

function executable(p) {
  try { return statSync(p).isFile() && (accessSync(p, constants.X_OK), true); } catch { return false; }
}

/**
 * Where `file` points, searched the way spawnSync would search it, or null.
 *
 * This matters because the sandbox wrapper hides ENOENT. Unwrapped, a
 * done-when naming a program that does not exist fails to SPAWN, and the
 * verifier grades that INCONCLUSIVE ("could not run"). Wrapped, the wrapper
 * spawns fine and its inner `exec` exits 127, which reads as the command
 * FAILING. That is the misgrade test/fleet/an-inconclusive-parent-is-not-
 * recorded-as-fail.test.js caught on the first full run of this change. So the
 * lookup happens here, and a miss returns the same ENOENT spawnSync would have
 * returned, with nothing spawned at all.
 */
function locate(file, env) {
  const f = String(file ?? "");
  if (!f) return null;
  if (f.includes("/")) return executable(f) ? f : null;
  for (const dir of String(env?.PATH ?? process.env.PATH ?? "").split(":")) {
    if (!dir || !isAbsolute(dir)) continue;
    const p = join(dir, f);
    if (executable(p)) return p;
  }
  return null;
}

function enoent(file) {
  const error = Object.assign(new Error(`spawnSync ${file} ENOENT`), { code: "ENOENT", errno: -2, syscall: `spawnSync ${file}`, path: file });
  return { pid: 0, output: null, stdout: "", stderr: "", status: null, signal: null, error };
}

/** Wrap a spawnSync-shaped function so every spawn it makes runs inside `sb`. */
export function sandboxedSpawn(spawn, sb) {
  if (!sb?.contained) return spawn;
  // Round 2, 2026-10-20: `sb.wrap` can throw (the Linux wrapper makes its
  // scratch mount point on demand, and TMPDIR can vanish after the probe).
  // That is the sandbox not starting, so it is returned as a spawn ERROR —
  // the verifier grades it INCONCLUSIVE ("could not run") — and never thrown
  // out of verify(), and never run unwrapped.
  const guarded = (f) => (...a) => {
    try { return f(...a); }
    catch (err) {
      const error = Object.assign(new Error(`the egress sandbox (${sb.mechanism}) could not wrap the graded command: ${err?.code || err?.message}`), { code: "ESANDBOX" });
      return { pid: 0, output: null, stdout: "", stderr: "", status: null, signal: null, error };
    }
  };
  return guarded((file, argsOrOpts, maybeOpts) => {
    // spawnSync(cmd, {shell: true}): run the same thing through /bin/sh -c, inside.
    if (!Array.isArray(argsOrOpts)) {
      const opts = { ...(argsOrOpts || {}) };
      if (opts.shell) {
        delete opts.shell;
        const w = sb.wrap("/bin/sh", ["-c", file], opts.env, opts.cwd);
        return runIn(sb, spawn, w, opts);
      }
      const w = sb.wrap(file, [], opts.env, opts.cwd);
      return runIn(sb, spawn, w, opts);
    }
    // A relative path is resolved against the child's cwd, as spawnSync would.
    const opts = maybeOpts || {};
    const at = locate(String(file).includes("/") && !isAbsolute(String(file)) && opts.cwd ? join(opts.cwd, file) : file, opts.env);
    if (!at) return enoent(file);
    const w = sb.wrap(at, argsOrOpts, opts.env, opts.cwd);
    return runIn(sb, spawn, w, { ...opts, shell: false });
  });
}
