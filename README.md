# Session Twin

**AI employees that can't mark their own work done.**

A team that runs on the Claude Code subscription you already pay for. The self-hosted software is free under the AGPL; model usage is billed to your own Claude subscription or API key.

You hire AI employees for roles across 18 departments, from Engineering and Product to Sales, Finance and Legal, and give them missions on your repositories. Everything that needs you waits in one **Needs You** queue. When a mission ends, a verifier process separate from the employee runs the check the mission names, and the mission comes with a receipt from a hash-chained ledger. The ledger is tamper-evident, not tamper-proof: an edit after the fact shows when the chain is recomputed, but it is not prevented.

**Try the hosted office:** [sessiontwin.ai](https://sessiontwin.ai) is invite-only for now. Join the waitlist there.

## Why it exists

- **Roles you would otherwise hire people for.** The hire dialog offers 18 department templates, including Engineering (Backend Engineer, Frontend Engineer), Product (Product Manager), Design (UI Designer), Security (Security Engineer), Marketing, Sales (Account Executive), Customer Operations, Finance (Finance Lead) and Legal (Legal Drafts). Each employee is Claude Code, started on your machine by a small worker called `morning`.
- **The hours lost checking whether "done" is really done.** Instead of re-reading an agent's work to decide whether it finished, you read the verdict a separate verifier recorded, with its evidence, and the receipt behind it.
- **One place to answer your agents.** Decisions, plans to approve and credentials an employee asks for wait in Needs You, instead of being scattered across sessions.

## What it does

- **An office, not a chat.** Hire employees from department templates, assign missions on repositories you register by `owner/name`, and follow them in one place. Elena, the Chief of Staff, is the rail where you talk to the company and see what needs you.
- **Verdicts the employee doesn't write.** When a mission ends, its *done-when* (for example your repository's own tests, with the test files guarded against edits) is run by a verifier process, not by the employee. The result is **PASS**, **FAIL**, **INCONCLUSIVE** or **ABANDONED**, recorded with its evidence. A PASS checked on your machine is labelled *worker-attested*.
- **A record you can audit.** stwin, the governance runtime, freezes each mission's contract and records every effect proposed, authorised and resolved on a hash-chained ledger the employee cannot write to, so an edit after the fact shows.
- **One approval queue.** Anything an employee needs from you — a decision, a plan to approve, a credential — waits in *Needs You*.
- **Your machine, your subscription.** The office, the control plane and the database run locally. The only outside service a mission uses is the one Claude Code itself calls, under your login.

An employee cannot mark its own work done, and the limits of that claim are published, not hidden: see [KNOWN-LIMITS.md](KNOWN-LIMITS.md). The five shell spellings that turn a composed check into one program forged a PASS when measured on 2026-10-24; that limit is closed, refused and guarded by a test since 2026-12-18. A deleted failing test plus an empty test file forged a PASS when measured on 2026-10-26; that limit is closed too, with its own guard. The four hook gaps that let a governed employee act ungoverned, recorded 2026-10-24, are closed; six more hook gaps recorded that day are not re-checked and stay UNVERIFIED. A qualifying unattended night has never run.

## Self-host quickstart

You need Node 22+, Docker (running), git, Claude Code signed in (`claude auth status`), and about 4 GB of disk for the Docker images. Linux is tested; see [Limitations](#limitations).

### One-command setup

```bash
curl -fsSL https://raw.githubusercontent.com/sessiontwin/sessiontwin/main/install.sh | sh
```

<!-- npx sessiontwin: re-enable once the `sessiontwin` package is published to npm. -->

Want to try the full loop without signing into Claude Code first? Pass `--demo` to run the bundled scripted demo participant (verified by the real, independent `stwin` verifier, producing a hash-chained, tamper-evident — not tamper-proof — receipt):

```bash
curl -fsSL https://raw.githubusercontent.com/sessiontwin/sessiontwin/main/install.sh | sh -s -- --demo
```

The one-command setup checks prerequisites, clones the repository into `~/.sessiontwin/app` (or uses your current checkout), installs dependencies, starts the local Supabase stack in Docker and the office at <http://localhost:8787>, creates your founder account (password in `.selfhost/founder-password`), pairs the local `morning` worker on loopback, registers the bundled demo repository, hires a demo employee, and runs the first demo mission to a verified receipt.

### Manual setup (from a checkout)

```bash
git clone https://github.com/sessiontwin/sessiontwin.git
cd sessiontwin
npm install
npm ci --prefix packages/morning    # the worker's dependencies
npm run selfhost
```

`npm run selfhost` checks the machine first (including that Claude Code is signed in) and names anything missing, then starts a local Supabase stack in Docker, applies every migration, serves the edge functions, creates the owner account and starts the office at <http://localhost:8787>. The first run downloads the Docker images and takes several minutes. It ends by printing the next steps:

1. Open <http://localhost:8787/login>, tick the Terms checkbox, choose *Use password instead*, and sign in as the founder. The password is in `.selfhost/founder-password`. The first sign-in lands on a setup page that offers a macOS helper, even on Linux; skip it and use the terminal steps.
2. Connect the worker from a git checkout of the repository your employees will work on: `node packages/morning/bin/morning.js connect --api http://127.0.0.1:54321/functions/v1`. It works with or without an interactive terminal: in a script, CI or redirected output it prints the code and the link there anyway, with a warning that they are written to that output (`--no-tty` is still accepted, and no longer needed). Approve the code it prints in the office.
3. In **Setup**, register that repository by `owner/name`. Then **Hire** an employee, open the employee in **Chat**, write the mission in *Instruct …*, choose how it will be known to be done, and **Send**.
4. Start the worker: `STWIN_ALLOW_SAME_UID_PARTICIPANT=1 STWIN_PARTICIPANT_SAME_UID=1 node packages/morning/bin/morning.js watch`. Read [Security, in plain words](SELF-HOST.md#security-in-plain-words) before you set those two variables.

`npm run selfhost:down` stops it and keeps the data; `npm run selfhost:reset` deletes it. Every step, port and failure mode is in **[`SELF-HOST.md`](SELF-HOST.md)**.

**Just want the done gate for Claude Code?** The sessiontwin-verify plugin's home is [sessiontwin/sessiontwin-verify](https://github.com/sessiontwin/sessiontwin-verify).

---

## The verifier on its own: sessiontwin-verify

![Claude tries to stop with the test red, the stop is refused, Claude fixes the code, the receipt says PASS](packages/stwin/docs/demo/stwin-demo.gif)

```bash
claude plugin install sessiontwin-verify --marketplace sessiontwin/sessiontwin
```

You commit one line, the check that means "done" (for example `npm test`), as
`.stwin/done-when`. When Claude tries to stop and that check is red on a clean
copy of the committed work, the stop is refused, Claude is told which tests
fail, and every verdict leaves a hash-chained receipt in `.stwin/receipts/`.

```text
stwin: blocked stop 1 of 3 — FAIL: adds two numbers      <- Claude tried to stop with the test red
                                                            Claude fixes add.js
stwin receipt #3: PASS                                    <- the next stop runs the check again
```

The gate runs the repository's committed check at the end of every turn, with
no permission prompt: enable it only in repositories you trust. Details in the
[plugin README](packages/stwin/plugin/README.md) and
[`packages/stwin`](packages/stwin/README.md).

The same marketplace also carries **Workforce** (`plugins/workforce`), 64
company roles as Claude Code agents:
`claude plugin install workforce --marketplace sessiontwin/sessiontwin`.

## How it fits together

```
  you, in a browser                        this machine
  ─────────────────                        ────────────
  the office (React SPA, src/)  ──HTTP──▶  the plane: Supabase
     hire · instruct · read verdicts          Postgres (supabase/migrations/)
                                              edge functions (supabase/functions/)
                                              pg_cron ticks `advance` every 5 minutes
                                                    ▲
                                                    │ claims missions, reports
                                                    │ steps, verdicts, evidence
                                              morning (the worker)
                                                    │ starts, per mission
                                                    ▼
                                              stwin  ──▶  Claude Code (the employee)
                                              contract · ledger · verifier
```

| part | where | what it does |
|---|---|---|
| **the office** | `src/`, `index.html`, `vite.config.js` | The web app: the office, the people in it, hiring, missions, verdicts. `npm run dev` serves it on port 8787. |
| **the plane** | `supabase/` | The control plane: the company's state in Postgres, and the edge functions `workspace`, `report`, `verify`, `answer`, `health`, `notify`, `billing`, `stripe-webhook`. |
| **morning** | `packages/morning` | The worker on your machine. It links to the plane (`morning connect`), claims queued missions (`morning watch`), and runs each one through stwin. |
| **stwin** | `packages/stwin` | The governance runtime and the sessiontwin-verify plugin: contract, ledger, verifier. morning vendors it. |
| **mcp** | `mcp/` | An MCP server that exposes the plane's actions to an MCP client. |
| **Workforce** | `plugins/workforce` | The Workforce plugin for Claude Code. |

`base44/` and `functions/` hold the control plane's earlier implementation,
kept because some tests and the ledger demo ([`web/ledger.html`](web/ledger.html))
run against it.

## Security model, in short

**The employees run as your user account, with your Claude login.** The runtime
scrubs secrets from their environment, but it is not a container or a sandbox:
an employee can read any file your user can, and can use the network the way
Claude Code can. Public sign-up is off on the local plane, the worker gets a
credential only after you approve its code in the office, and on Docker's
default settings the local API and database ports are published on all
interfaces — `npm run selfhost` checks for that on every start and stops unless
you pass `--allow-lan`. To keep them on this machine, set `default-network-opts`
(`com.docker.network.bridge.host_binding_ipv4: 127.0.0.1`) in Docker's
`daemon.json`, restart Docker, then run `npm run selfhost:down` and
`npm run selfhost`. The full model, and the Docker fix, are in
[`SELF-HOST.md`](SELF-HOST.md#security-in-plain-words). To report a
vulnerability, see [`SECURITY.md`](SECURITY.md).

## Develop and test

```bash
npm run check   # the chain bin/check-all.js runs, not every command in this README
```

```bash
npm test --prefix packages/stwin      # the runtime and the plugin
npm ci --prefix packages/morning && npm test --prefix packages/morning   # the worker
npm ci --prefix mcp && npm test --prefix mcp                              # the MCP server
```

See [`CONTRIBUTING.md`](CONTRIBUTING.md) for the toolchain, the gates and the
contributor licence agreement.

## Limitations

The full list, with reproductions, is in [KNOWN-LIMITS.md](KNOWN-LIMITS.md). In short:


- **The verifier runs the employee's own tests.** It is built so that an
  employee cannot mark its own work done, and the known ways around it are
  written out, with reproductions, in [`KNOWN-LIMITS.md`](KNOWN-LIMITS.md).
  A check the verifier cannot read by construction grades INCONCLUSIVE even
  when the work is honest. Read that page before you trust a verdict.
- **Receipts are local and unsigned.** The ledger is tamper-evident, not
  tamper-proof: an edit shows, it is not prevented.
- **You run a machine.** Missions run on a computer you control, with Node 22+,
  Docker and a signed-in Claude Code. The employees are not sandboxed: they run
  as your user account (see [Security model, in short](#security-model-in-short)).
- **Platforms.** Linux is tested. macOS is not yet measured; Windows is not
  supported.
- **Self-host only.** This is one person's office on one machine, not a
  production deployment. Billing, GitHub sign-in, Gmail, social posting and
  push notifications need keys the self-host does not set up.
- **Not on npm yet.** The worker installs from `packages/morning` of a clone,
  and the `stwin` CLI runs from `packages/stwin`.
- **Roadmap:** an unattended overnight run end to end, a stranger reaching a
  verdict on their own machine from a fresh clone, macOS measured, and the
  worker and runtime published as packages.

## Licence

The office, the plane, the MCP server and the worker are licensed under the GNU
AGPL v3 only ([`LICENSE`](LICENSE)). `packages/stwin` (including the
sessiontwin-verify plugin) and `plugins/workforce` are licensed under the Apache
License 2.0. [`NOTICE`](NOTICE) says which part is under which licence.

Claude and Claude Code are trademarks of Anthropic, PBC. This project is not
affiliated with or endorsed by Anthropic.
