# The Company OS, walked in a real browser

**Who this is for:** someone with this checkout (the worker and the runtime
are its `packages/morning` and `packages/stwin`), Docker running, and Chromium for Playwright. **What it does:** it
brings up the self-host stack (SELF-HOST.md), walks every primary journey of
the office as a new founder in Chromium, writes PASS / FAIL / NOT_MEASURED
for each step with a screenshot, and tears the stack down.

```
npm ci && npm ci --prefix packages/morning   # this checkout, and the worker's dependencies
node e2e/company-os/run.mjs             # up → walk → reset
node e2e/company-os/run.mjs --keep      # leave the stack running afterwards
node e2e/company-os/run.mjs --reuse     # walk an already-running `npm run selfhost`; never tears it down
node e2e/company-os/run.mjs --out <dir> # where results and screenshots go (default .selfhost-e2e/<time>/)
```

If Docker Hub, public.ecr.aws or ghcr.io is blocked or rate-limited on your
machine, set the registry the Supabase CLI pulls from, exactly as for
`npm run selfhost` (SELF-HOST.md, trouble table):
`SUPABASE_INTERNAL_IMAGE_REGISTRY=docker.io node e2e/company-os/run.mjs`.

## What it refuses

| exit | means |
|---|---|
| 3 | **`REFUSED DOCKER_ABSENT`** — `docker` is not on PATH, or its daemon does not answer `docker info`. Nothing was started. Guarded by `test/the-company-os-browser-walk-refuses-without-docker.test.js` |
| 2 | harness failure — the stack did not come up, the worker is not on disk, or the walk could not start. No verdict about the product |
| 1 | the walk ran and at least one step is FAIL or NOT_MEASURED |
| 0 | every step PASS |

## What it walks

The steps, in order, are in `journeys.mjs`. Each one names the observable it
was decided on (a database row read with `psql`, a URL, a string the office
renders), never only the absence of an error.

- signed out: the 404 page; the sign-in door; *Continue with Google*; a
  sign-up by an address nobody invited (no `auth.users` row, and the door says why);
- sign in; the company (one per founder on this plane, opened by them first sign-in); onboarding setup;
- Setup: `morning connect --api <local functions>` and *Approve this machine*; register the repository;
- Brief; People → Hire (every department's role list is written to `hire-roles.json`); the hire;
- the Chief of Staff chat: an objective in plain words, then through the *Objective…* chip;
- People → Dana: a mission with the repo-tests bar; the mission page with no worker running;
- the worker: a scripted mission claimed and verified; Work; the mission page (status, ledger, verdict, owner);
- Needs You → Approve / Deny / Talk to;
- Settings; the Plan tab without Stripe keys; `/billing-success` opened directly;
- the plane down (API gateway stopped) and hung (paused);
- a phone viewport (390×844): Brief, People, Needs You;
- sign out.

## What it does not claim

- **The executor is scripted.** The worker is `morning watch --once --demo`:
  morning's bundled participant (`cli://script`), no model and no Claude login.
  A real model run is never claimed. The office offers no scripted executor, so
  the one mission the scripted worker closes is started through the plane's
  `start_machine_mission` with the founder's own session; the office's own
  mission (Claude Code) is queued from the UI and the scripted worker is
  checked to *refuse* it.
- **Two things are seeded, and their steps say so:** the Needs You approvals
  are rows inserted with `psql` (on a fresh self-host nothing raises one
  without a failing objective), and the repository is a local bare repo with
  one red test.
- The worker runs as the same user as the walk
  (`STWIN_PARTICIPANT_SAME_UID=1`), the posture SELF-HOST.md describes.
- Nothing here talks to a hosted plane: `plane.json` must be loopback or the
  walk refuses.

## Output

`<out>/results.md` (the table), `results.json`, `screenshots/NN-<step>.png`,
and the raw text behind the verdicts (`connect.log`, `watch-demo.log`,
`mission-page.txt`, `billing.txt`, `plane-down.txt`, `console-errors.txt`, …).
