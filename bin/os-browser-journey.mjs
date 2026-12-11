#!/usr/bin/env node
/**
 * Real-browser Company OS journey against local Vite + DEV Runtime.
 *
 * Proves the cursor-grade React shell (not the retired vision iframe):
 *   Hire → Employees → Needs You → Elena → Connections → refresh persistence
 *
 *   SESSIONTWIN_LOCAL_LIVE=1 npm run e2e:os-browser
 *   (requires: SESSIONTWIN_LOCAL_LIVE=1 — the journey signs in with the service
 *   bearer `/__local_live` injects from ~/.morning/sessiontwin-service.env, and
 *   since E1 (2026-10-29) a dev server serves that only when started with
 *   SESSIONTWIN_LOCAL_LIVE=1, never in the self-host office. Either let this
 *   journey start vite on OS_E2E_PORT (default 8787) with that variable set, or
 *   run `SESSIONTWIN_LOCAL_LIVE=1 npm run dev` there first. Without it the
 *   journey refuses by name, exit 2. Measured 2026-10-29 before the refusal: on
 *   a plain dev server with no plane named, it walked the SIMULATED local
 *   preview (fixture sample data) and printed "ALL PASSED" — a green for a
 *   company that is not theirs; with a plane named, a signed-out /os lands on
 *   /login and the walk fails there. Neither is this journey.)
 */
import { spawn, execSync } from "node:child_process";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { launchChromium, describeBuild } from "../test/chromium-build.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const PORT = process.env.OS_E2E_PORT || "8787";
const BASE = process.env.OS_E2E_BASE || `http://localhost:${PORT}`;
const URL = `${BASE}/os`;

function log(step, detail = "") {
  console.log(`  · ${step}${detail ? ` — ${detail}` : ""}`);
}

/**
 * A MARKER THIS APP SERVES AND A STRANGER DOES NOT.
 *
 * `waitForServer` returned true for ANY status > 0 — a 404 from somebody else's
 * server counted as "our app is up". On 2026-08-24 another project on this
 * machine held port 8787 (`node app/server/start.js 8787`, from a different
 * repository, a different Claude session), so vite was never spawned and this
 * journey graded that server instead: `/os` returned "not found", `.nav-item`
 * never appeared, and the failure read as a product defect for hours.
 *
 * The first check on the page — `ck("loaded /os", /\/os/.test(page.url()))` —
 * passed too, because navigating to a 404 still leaves you at that URL. A test
 * that verifies the address rather than the tenant will grade a stranger's app
 * and call it yours.
 *
 * AND THE MARKER MUST BE LOOKED FOR WHERE THE APP LIVES. Measured 2026-09-17,
 * on a machine that had never run this gate: the pre-spawn probe asked `/os`,
 * but the wait after spawning vite polled `/` — and `/` is no longer the React
 * shell. vite.config.js serves the v4 landing there ("Live `/` is the v4
 * landing, not the React shell"), whose title is the long company sentence
 * and which carries no `id="root"`. So `whoIsServing("/")` answered "foreign"
 * for a vite that was up in 358 ms, and after 45 s this gate printed
 * "FAIL — Vite not reachable" — on every tree, forever, while R8 (stranger
 * smoke) was recorded as run. The wait now polls the same URL the probe and
 * the journey use, `/os`, so "up" means the tenant is up.
 */
const OURS = /<title>\s*sessiontwin\s*<\/title>|id="root"/;

/** Who is holding the port, best effort — a name is worth more than "in use". */
function portHolder(port) {
  try {
    const out = execSync(`lsof -nP -iTCP:${port} -sTCP:LISTEN 2>/dev/null | tail -1`, { encoding: "utf8" }).trim();
    if (!out) return null;
    const [command, pid] = out.split(/\s+/);
    let cwd = "";
    try {
      cwd = execSync(`lsof -p ${pid} -a -d cwd -Fn 2>/dev/null | grep '^n' | head -1`, { encoding: "utf8" })
        .trim().replace(/^n/, "");
    } catch { /* not fatal */ }
    return `${command} (pid ${pid})${cwd ? ` in ${cwd}` : ""}`;
  } catch {
    return null;
  }
}

/** true = ours, false = nothing there, "foreign" = someone else answers. */
async function whoIsServing(url) {
  try {
    const res = await fetch(url, { redirect: "manual" });
    if (res.status <= 0) return false;
    const body = await res.text().catch(() => "");
    return OURS.test(body) ? true : "foreign";
  } catch {
    return false;
  }
}

async function waitForServer(url, ms = 45000) {
  const start = Date.now();
  while (Date.now() - start < ms) {
    if (await whoIsServing(url) === true) return true;
    await sleep(300);
  }
  return false;
}

async function loadPlaywright() {
  const require = createRequire(import.meta.url);
  try {
    return require(join(ROOT, "node_modules/playwright"));
  } catch {
    /* install locally for this gate */
  }
  try {
    /* The version is package.json's pin, never a second literal here: a copy
     * of it stayed at 1.55.0 (GHSA-7mvr-c777-76hp) after the pin moved
     * (the npm audit triage of 2026-10-29). No pin, no install. */
    const pin = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")).devDependencies?.playwright;
    if (!/^\d+\.\d+\.\d+$/.test(String(pin ?? ""))) throw new Error(`package.json pins no exact playwright version (${JSON.stringify(pin)})`);
    log("install", `playwright@${pin} (dev one-shot, not a product dep)`);
    execSync(`npm install --no-save playwright@${pin}`, { cwd: ROOT, stdio: "inherit" });
    execSync("npx playwright install chromium", { cwd: ROOT, stdio: "inherit", shell: true });
    return require(join(ROOT, "node_modules/playwright"));
  } catch (e) {
    /* A browser this harness could not obtain is not a product verdict. On a
     * machine whose egress denies cdn.playwright.dev this used to die with an
     * unhandled exception and exit 1 — the exit code the journey reserves for
     * "the product failed". Exit 2 is the harness saying it never got to look. */
    console.error(`\nHARNESS FAILURE — a browser could not be installed, so nothing was graded.`);
    console.error(`  ${String(e?.message || e).split("\n")[0]}`);
    console.error(`  Install playwright + chromium by hand, or run where the download is allowed.`);
    process.exit(2);
  }
}

async function main() {
  console.log("\nos-browser-journey — Company OS /os (React)\n" + "=".repeat(48));

  let vite = null;
  // Refuse a stranger BEFORE spending 45 seconds proving nothing — and before
  // installing a browser. The refusal is one HTTP request; the install is a
  // network download that a locked-down machine cannot make, and a harness
  // that dies fetching Chromium never gets to say who was on the port.
  const serving = await whoIsServing(URL);
  if (serving === "foreign") {
    const holder = portHolder(PORT);
    console.error(`\nHARNESS FAILURE — port ${PORT} is answering, and it is not this app.`);
    console.error(`  holder: ${holder || "unknown"}`);
    console.error(`  This journey would have graded that server and reported its 404s as`);
    console.error(`  product defects. Free the port, or run with OS_E2E_PORT=<other>.`);
    process.exit(2);
  }
  const playwright = await loadPlaywright();

  /* THE BROWSER IS LAUNCHED BEFORE VITE, AND IT NAMES ITS BUILD.
   *
   * Measured 2026-10-08 on the gate machine: this journey called playwright's
   * own launch AFTER spawning vite. The pinned playwright wants
   * chromium_headless_shell-1187; the machine has only build 1234. The launch
   * threw "Executable doesn't exist", nothing caught it, and the process died
   * with exit 1 — the code this journey reserves for "the product failed" —
   * printing playwright's "run npx playwright install" banner and leaving the
   * vite it had just spawned listening on the port with no parent.
   *
   * Now the launch goes through launchChromium() in test/chromium-build.js,
   * the one function every browser suite and product-check use: the pinned
   * build first, an installed fallback build by explicit path only when the
   * pinned one is absent, and the run labelled with the build it got. No
   * chromium at all is NOT_MEASURED, exit 2, and because the browser is asked
   * for before vite is spawned, an absent browser costs nothing and leaves no
   * server behind. Nothing is downloaded here. */
  let browser;
  let page;
  try {
    const launched = await launchChromium(playwright, { root: ROOT });
    browser = launched.browser;
    log("browser", describeBuild(launched.build));
    page = await browser.newPage();
  } catch (e) {
    // One line, without playwright's "browserType.launch:" prefix or its
    // "npx playwright install" banner: the reason, not a stack.
    const first = String(e?.message || e).split("\n")[0].replace(/browserType\.launch:\s*/g, "");
    if (browser) await browser.close().catch(() => null);
    if (e?.absent) {
      console.error(`\nHARNESS FAILURE — NOT_MEASURED: no chromium build, so nothing was graded.`);
      console.error(`  ${describeBuild(e.build || {})}`);
      console.error(`  ${first}`);
      console.error(`  Nothing was downloaded. Install a chromium build by hand, or point PLAYWRIGHT_BROWSERS_PATH at one.`);
    } else {
      // A browser that is there and will not start is still the harness, not
      // the product: exit 2, never 1.
      console.error(`\nHARNESS FAILURE — NOT_MEASURED: chromium would not launch, so nothing was graded.`);
      if (e?.build) console.error(`  ${describeBuild(e.build)}`);
      console.error(`  ${first}`);
    }
    process.exit(2);
  }

  /* THE JOURNEY NEEDS THE OPT-IN, AND SAYS SO BY NAME (E1, 2026-10-29).
   * A vite this journey starts inherits this environment, so without
   * SESSIONTWIN_LOCAL_LIVE=1 it serves no bearer, and the steps below grade
   * the simulated preview (no plane) or /login (a plane) — see the header.
   * A server already up says for itself:
   * vite.config.js answers `/__local_live` 404 "refused on this dev server"
   * when it was not opted in. Either is a harness failure, exit 2. */
  const OPT_IN = "SESSIONTWIN_LOCAL_LIVE=1";
  const refuseOptIn = async (why) => {
    console.error(`\nHARNESS FAILURE — NOT_MEASURED: this journey requires ${OPT_IN}, so nothing was graded.`);
    console.error(`  ${why}`);
    console.error(`  Run \`${OPT_IN} npm run e2e:os-browser\` (it starts vite with it), or start \`${OPT_IN} npm run dev\` on port ${PORT} first.`);
    await browser.close().catch(() => null);
    process.exit(2);
  };
  if (serving === true) {
    const said = await fetch(`${BASE}/__local_live`, { redirect: "manual" })
      .then(async (r) => (r.status === 404 ? await r.text() : ""))
      .catch(() => "");
    if (/refused on this dev server/.test(said)) {
      await refuseOptIn(`the dev server on ${BASE} was not started with it: ${said.trim()}`);
    }
  } else if (process.env.SESSIONTWIN_LOCAL_LIVE !== "1") {
    await refuseOptIn(`SESSIONTWIN_LOCAL_LIVE is ${JSON.stringify(process.env.SESSIONTWIN_LOCAL_LIVE ?? null)} here, and the vite this journey would start inherits it.`);
  }

  let up = serving === true;
  if (!up) {
    log("start", `vite --port ${PORT}`);
    vite = spawn("npx", ["vite", "--port", PORT, "--strictPort"], {
      cwd: ROOT,
      stdio: "pipe",
      env: { ...process.env },
    });
    up = await waitForServer(URL, 45000);
  }
  if (!up) {
    console.error(`FAIL — Vite not reachable at ${URL} (looked for the app marker, not any status)`);
    await browser.close().catch(() => null);
    if (vite) vite.kill();
    process.exit(2);
  }
  log("server", BASE);

  const failures = [];
  const uncovered = [];
  let needsDemoPass = false;
  const ck = (label, ok, detail = "") => {
    console.log(`  ${ok ? "✓" : "✗"} ${label}${detail ? ` — ${detail}` : ""}`);
    if (!ok) failures.push(label);
  };

  try {
    await page.goto(URL, { waitUntil: "domcontentloaded", timeout: 45000 });
    ck("loaded /os", /\/os/.test(page.url()), page.url());

    // Cursor-grade shell — no vision iframe.
    const iframeCount = await page.locator('iframe[src*="ultimate-vision"]').count();
    ck("no ultimate-vision iframe", iframeCount === 0);

    await page.waitForSelector(".nav-item", { timeout: 30000 });
    const navText = await page.locator("nav, .os-nav, aside").first().innerText().catch(() => "");
    const bodyBoot = await page.locator("body").innerText();
    // The nav is five doors plus Hire as a standing action. This asserted
    // "Employees", which was the sidebar's own name for the door the phone
    // tab bar already called People; the rename made them agree.
    //
    // 2026-09-17: Hire is a `.nav-action` button that sits BESIDE
    // `<nav className="doors">` (OS.runtime.jsx), not inside it, so reading
    // the nav's innerText for "Hire" failed on a shell where the Hire panel
    // opened two checks later. The doors are asked of the nav; the standing
    // action is asked of the element that carries it.
    const hireAction = await page.locator(".nav-action", { hasText: /hire/i }).count();
    ck(
      "cursor-grade nav present",
      ["Brief", "Needs You", "Work", "People", "Setup"]
        .every((d) => new RegExp(d, "i").test(navText || bodyBoot)) && hireAction > 0,
      `${(navText || bodyBoot).slice(0, 120)} · hire actions: ${hireAction}`,
    );

    // DEV bypass banner or company name should appear without Base44 login.
    ck(
      "local preview / company shell loads",
      /Northstar|Company|Overview|local preview|Employees/i.test(bodyBoot),
      bodyBoot.slice(0, 100),
    );

    const hireName = `E2E Mira ${Date.now().toString(36).slice(-4)}`;

    await page.getByRole("button", { name: /^Hire$/i }).first().click();
    await page.waitForSelector('.hire-panel.open, [role="dialog"][aria-label="Hire"]', { timeout: 8000 });
    ck("hire panel opened", true);

    // Department → Role → details → review
    await page.locator(".hire-opt").first().click();
    await sleep(200);
    await page.locator(".hire-opt").first().click();
    await page.getByRole("button", { name: /^Continue$/i }).click();
    await page.locator("#hire-name").fill(hireName);
    await page.locator("#hire-mission").fill("Prove Hire→Employees→Needs You never invents work");
    await page.getByRole("button", { name: /Review offer/i }).click();
    // The review step's button says "Hire" (founder vocabulary, 2026-09-17);
    // scoped to the panel so the nav's own Hire action is not the match.
    await page.locator(".hire-panel").getByRole("button", { name: /^Hire$/i }).click();
    await sleep(1800);

    // A hire that fails used to leave this dialog open with nothing in it, and
    // the next click timed out against the modal instead of reporting why.
    // Read the refusal the panel now shows and fail on THAT.
    // Three outcomes, and only one of them is a defect.
    //
    // This fixture authenticates with the service bearer injected by
    // `/__local_live`. `hire_agent` is owner-only and a service token is not
    // an owner, so the honest result here is a REFUSAL — the product is right
    // to say no, and making it say yes would mean whitelisting hire_agent in
    // SERVICE_TOKEN_OWNER_ACTIONS, i.e. buying a green run with a hole in an
    // authorization boundary. So: a visible refusal passes, a SILENT failure
    // fails (that is the real defect, and it hid this one for a whole run),
    // and the owner path is reported NOT COVERED rather than quietly skipped.
    const stuck = await page.locator(".hire-panel.open").count();
    let hired = false;
    if (!stuck) {
      hired = true;
      ck("hire completes", true);
    } else {
      const why = (await page.locator(".hire-error").innerText().catch(() => "")).trim();
      if (!why) {
        ck("hire completes", false, "panel stayed open and said nothing — a refusal you cannot see");
        throw new Error("hire neither completed nor explained itself");
      }
      ck("a refused hire explains itself in the panel", true, why);
      needsDemoPass = true;
      // Close the dialog so the rest of the journey can run at all.
      await page.locator(".hire-panel .hire-close, .hire-panel button[aria-label='Close']")
        .first().click().catch(async () => { await page.keyboard.press("Escape"); });
      await sleep(400);
    }

    // Employees
    await page.getByRole("button", { name: /^People$/i }).first().click();
    await sleep(600);
    const employeesText = await page.locator("main, .os-main, .content, body").first().innerText();
    if (hired) ck("hire visible on People", employeesText.includes(hireName), hireName);
    else ck("People view renders", /People|employee|Hire/i.test(employeesText), employeesText.slice(0, 80));

    /* PEOPLE · CHAT — the door a founder states a bar in.
     *
     * Added 2026-09-17 with the control itself. Every other guard on it reads
     * source or the built chunk; neither can tell whether a browser renders
     * it, whether the second field appears when the user asks for "contains", or
     * whether Send is actually unreachable behind a refused path. A control
     * that is right in the tree and inert in the browser is the failure this
     * step exists to catch. It asks nothing of the network: the bar is graded
     * entirely on the client until Send, so nothing here queues work.
     *
     * The fixture roster opens on an employee bound to another tool, which is
     * the first thing worth checking: a bar only attaches to build work for
     * Claude, so beside anyone else the control must not be offered at all. */
    await page.getByRole("button", { name: /^Chat$/i }).first().click();
    await sleep(900);
    const barKind = page.locator("#employee-chat-bar-kind");
    const firstWho = (await page.locator(".employee-chat-pane h2").innerText().catch(() => "")).trim();
    const firstTool = (await page.locator(".employee-chat-context-chip.muted").last().innerText().catch(() => "")).trim();
    if (firstTool && !/claude/i.test(firstTool)) {
      ck(
        "no bar is offered beside an employee who cannot take build work",
        (await barKind.count()) === 0,
        `${firstWho} · ${firstTool}`,
      );
    }

    /* Walk the roster to a Claude employee rather than naming one: the fixture
     * cast is not this gate's to pin. If there is none, say so — an unfindable
     * control is not a passing one. */
    const roster = page.locator("#employee-chat-roster-list .activity-row");
    const rosterN = await roster.count();
    let claudeWho = "";
    for (let i = 0; i < rosterN && !claudeWho; i += 1) {
      await roster.nth(i).click();
      await sleep(300);
      if (await barKind.count()) {
        claudeWho = (await page.locator(".employee-chat-pane h2").innerText().catch(() => "")).trim();
      }
    }
    ck("the bar control renders beside a Claude employee", Boolean(claudeWho), claudeWho || `${rosterN} people, none offered one`);

    if (claudeWho) {
      const say = page.locator(".employee-chat-bar-say");
      const sendBtn = page.locator("#employee-chat-composer button[type=submit]");
      await page.locator("#employee-chat-composer input").fill("Add a /login page with an email field");

      await barKind.selectOption("path-exists");
      await sleep(250);
      await page.locator(".employee-chat-bar-path").fill("../../etc/passwd");
      await sleep(250);
      const refusal = (await say.innerText().catch(() => "")).trim();
      ck(
        "a path that climbs out of the repository is refused at the keyboard",
        /inside the repository/i.test(refusal) && await sendBtn.isDisabled(),
        refusal.slice(0, 90),
      );

      await page.locator(".employee-chat-bar-path").fill("src/pages/Login.jsx");
      await sleep(250);
      const preview = (await say.innerText().catch(() => "")).trim();
      ck(
        "and a good one prints the sentence that will be graded",
        preview.includes("src/pages/Login.jsx") && !(await sendBtn.isDisabled()),
        preview.slice(0, 90),
      );

      await barKind.selectOption("grep-q");
      await sleep(250);
      ck(
        "\"contains this text\" asks for the text, and will not send without it",
        (await page.locator(".employee-chat-bar-pattern").count()) === 1 && await sendBtn.isDisabled(),
      );
    }

    // Needs You — only real judgments (seeded DEV may have some)
    await page.getByRole("button", { name: /Needs You/i }).first().click();
    await sleep(500);
    const needsText = await page.locator("main, .os-main, .content, body").first().innerText();
    ck(
      "Needs You view renders",
      /Needs you|judgment|approve|No open|awaiting|decision/i.test(needsText),
      needsText.slice(0, 140),
    );

    // Connections — honesty (CLI linked ≠ watch online)
    await page.getByRole("button", { name: /^Setup$/i }).first().click();
    await sleep(400);
    const connText = await page.locator("main, .os-main, .content, body").first().innerText();
    ck("Setup view renders", /GitHub|CLI|Gmail|machine|watch|Connect/i.test(connText));

    // Elena / chat rail
    const elena = page.locator("#elenaInput");
    ck("Elena chat rail present", (await elena.count()) > 0);
    if (await elena.count()) {
      await elena.fill("How many employees do we have?");
      // The rail's submit is "Send"; "Ask" is the phone bubble, which is not
      // mounted at this width. Accept either so the check follows the intent
      // (submit the chat) rather than one viewport's label.
      await page.getByRole("button", { name: /^(Send|Ask)$/i }).first().click();
      await sleep(1500);
      const chatText = await page.locator(".chat-rail, .rail-messages, aside").first().innerText().catch(() => "");
      ck(
        "Elena responds from Runtime facts",
        /employee|team|hired|Mira|Elena|standing|mission/i.test(chatText)
          || chatText.length > 40,
        chatText.slice(0, 120),
      );
    }

    // Same-tab refresh — DEV store uses sessionStorage
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector(".nav-item", { timeout: 20000 });
    await page.getByRole("button", { name: /^People$/i }).first().click();
    await sleep(700);
    const afterReload = await page.locator("main, .os-main, .content, body").first().innerText();
    if (hired) ck("hire survives refresh (DEV sessionStorage)", afterReload.includes(hireName), hireName);
    else ck("the shell survives a refresh", /People|employee|Hire/i.test(afterReload), afterReload.slice(0, 80));

    /* Honesty: empty progress should not invent fake steppers on overview.
     *
     * RE-ANCHORED 2026-09-17. This step used to open the Brief group and click
     * an "Overview" chip beside it. The soft look removed that chip on purpose
     * (OS.runtime.jsx NAV_GROUPS: `items: []`, "a second dashboard door beside
     * it was the two-doors-one-template complaint in miniature"), so the step
     * had been waiting 30 s for a button nobody renders and failing the whole
     * journey — a gate that could not pass, which is the same defect as a gate
     * that cannot fail, and it went unnoticed because the journey is not in
     * `npm test`. `overview` is still a VALID_SECTION and every old deep link
     * naming it still resolves, which is how it is reached now. The assertion
     * below is unchanged: this fixes how the page is opened, not what is
     * asked of it. */
    await page.goto(`${URL}${URL.includes("?") ? "&" : "?"}section=overview`, { waitUntil: "domcontentloaded" });
    await page.waitForSelector(".nav-item", { timeout: 20000 });
    await sleep(500);
    const overview = await page.locator("body").innerText();
    ck(
      "Overview does not claim Healthy as invented company health",
      !/\bHealthy\b/.test(overview) || /Running|Idle/.test(overview),
      overview.match(/Healthy|Running|Idle/)?.[0] || "no health label",
    );

  /* SECOND PASS — the owner path, on the local demo plane.
   *
   * The live pass above authenticates with the service bearer `/__local_live`
   * injects, and `hire_agent` is owner-only, so a completed hire is not
   * something that fixture can reach. The obvious way to reach it is to mint a
   * CLI token — and that is a trap: `workspaces.cli_token_hash` is ONE column,
   * so minting a second token does not add a credential, it silently revokes
   * the paired Mac. Covering a test by logging out the machine that runs the
   * founder's work is not a trade worth making, and `create_cli_token` does
   * not exist on this plane for exactly that reason.
   *
   * `?demo=1` runs the client against its local store, which implements
   * hire_agent with no cloud and no credential. That covers what this journey
   * is actually for — the founder's path through the UI. It does NOT prove the
   * cloud accepts a hire; `e2e:hub` covers that, against the real handler.
   */
  if (needsDemoPass) {
    log("pass 2", "owner path on the local demo plane (?demo=1)");
    const demoName = `E2E Demo ${Date.now().toString(36).slice(-4)}`;
    await page.goto(`${BASE}/os?demo=1`, { waitUntil: "domcontentloaded" });
    await sleep(2500);
    await page.getByRole("button", { name: /^Hire$/i }).first().click();
    await page.waitForSelector(".hire-panel.open", { timeout: 8000 });
    await page.locator(".hire-opt").first().click();
    await sleep(250);
    await page.locator(".hire-opt").first().click();
    await page.getByRole("button", { name: /^Continue$/i }).click();
    await page.locator("#hire-name").fill(demoName);
    await page.locator("#hire-mission").fill("Prove Hire→People survives the founder path");
    await page.getByRole("button", { name: /Review offer/i }).click();
    await sleep(400);
    // The review step's button says "Hire" (founder vocabulary, 2026-09-17);
    // scoped to the panel so the nav's own Hire action is not the match.
    await page.locator(".hire-panel").getByRole("button", { name: /^Hire$/i }).click();
    await sleep(2200);

    const stillOpen = await page.locator(".hire-panel.open").count();
    const demoErr = (await page.locator(".hire-error").innerText().catch(() => "")).trim();
    ck("owner-path hire completes", !stillOpen, demoErr || "");

    if (!stillOpen) {
      await page.getByRole("button", { name: /^People$/i }).first().click();
      await sleep(700);
      const t = await page.locator("main, body").first().innerText();
      ck("the hire appears on People", t.includes(demoName), demoName);
    }

    uncovered.push(
      "cloud acceptance of a hire — covered by e2e:hub against the real handler, "
      + "not by this browser journey",
    );
  }
  } catch (e) {
    console.error("FAIL — journey threw:", e.message || e);
    failures.push(e.message || "exception");
  } finally {
    await browser.close().catch(() => null);
    if (vite) {
      vite.kill("SIGTERM");
      await sleep(300);
    }
  }

  // A skipped check reported as nothing is how a partial run comes to read as
  // a full one. Anything this fixture could not establish is named here, and
  // "ALL PASSED" is never printed while something is uncovered.
  if (uncovered.length) {
    console.log("\n  NOT COVERED by this run:");
    for (const u of uncovered) console.log(`    · ${u}`);
  }
  const verdict = failures.length
    ? "FAILED"
    : uncovered.length
      ? "PASSED WITH GAPS"
      : "ALL PASSED";
  console.log(
    `\n${verdict} — os browser journey `
    + `(${failures.length} failures, ${uncovered.length} not covered)\n`,
  );
  process.exit(failures.length ? 1 : 0);
}

main();
