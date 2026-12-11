/**
 * THE COMPANY OS, WALKED AS A NEW FOUNDER, IN A REAL CHROMIUM.
 *
 * Runs against the plane `npm run selfhost` started (read from .selfhost/
 * plane.json, loopback only). Each journey is one recorded step: PASS / FAIL /
 * NOT_MEASURED, the observable it was decided on, and a screenshot.
 *
 * THE EXECUTOR IS SCRIPTED. The worker is `morning watch --once --demo`:
 * morning's bundled participant (cli://script), no model, no Claude login. A
 * real model run is NOT claimed by any line this writes. The office offers no
 * scripted executor, so the one mission the scripted worker runs is started
 * through the plane's own `start_machine_mission` with the founder's session
 * (the same call the office makes), and the step says so.
 *
 * Two things are SEEDED, and the steps say so: the Needs You approvals are
 * rows inserted with psql (nothing on a fresh self-host raises one without a
 * failing objective), and the fixture repository is a local bare repo.
 */
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { pass, fail, notMeasured, readOwnerDraft, needsYouTalkVerdict } from "./lib.mjs";
import { packageDir } from "../../bin/packages.mjs";

const PROJECT_ID = "sessiontwin-selfhost";
const DB = `supabase_db_${PROJECT_ID}`;
const KONG = `supabase_kong_${PROJECT_ID}`;
const REPO_ID = "founder-co/ledger";
const STRANGER = "stranger@not-invited.test";

function psql(sql) {
  const r = spawnSync("docker", ["exec", DB, "psql", "-U", "postgres", "-d", "postgres", "-tAc", sql], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`psql: ${String(r.stderr).trim().slice(0, 300)}`);
  return r.stdout.trim();
}
const q = (s) => `'${String(s).replace(/'/g, "''")}'`;

const text = async (page) => (await page.locator("body").innerText()).replace(/\s+\n/g, "\n");
const has = (s, re) => re.test(s);
const snippet = (s, re, n = 160) => {
  const m = re.exec(s);
  if (!m) return "";
  const i = Math.max(0, m.index - 40);
  return s.slice(i, i + n).replace(/\s+/g, " ").trim();
};

/** The fixture: a bare repo whose one test is red at base (the scripted participant's fix is one line). */
function makeFixture(work) {
  const seed = join(work, "seed", "ledger");
  const remote = join(work, "remotes", "founder-co", "ledger.git");
  const checkout = join(work, "checkout");
  mkdirSync(join(seed, "src"), { recursive: true });
  mkdirSync(join(seed, "tests"), { recursive: true });
  mkdirSync(join(work, "remotes", "founder-co"), { recursive: true });
  writeFileSync(join(seed, "package.json"), `${JSON.stringify({ name: "ledger", private: true, scripts: { test: "python3 -m unittest discover -s tests -q" } }, null, 2)}\n`);
  writeFileSync(join(seed, ".gitignore"), ".stwin/\n__pycache__/\n*.pyc\n.morning-scratch\n.sessiontwin*\n");
  writeFileSync(join(seed, "src", "__init__.py"), "");
  writeFileSync(join(seed, "tests", "__init__.py"), "");
  writeFileSync(join(seed, "src", "math.py"), '"""Basic math helpers for the ledger."""\n\ndef divide(a, b):\n    return a / b\n');
  writeFileSync(join(seed, "tests", "test_math.py"), [
    "import unittest", "from src.math import divide", "", "",
    "class TestDivide(unittest.TestCase):",
    "    def test_normal(self):", "        self.assertEqual(divide(10, 2), 5)", "",
    "    def test_zero_raises(self):", "        with self.assertRaises(ValueError):", "            divide(1, 0)", "", "",
    'if __name__ == "__main__":', "    unittest.main()", "",
  ].join("\n"));
  const env = { ...process.env, GIT_AUTHOR_NAME: "Founder Co", GIT_AUTHOR_EMAIL: "owner@founder-co.test", GIT_COMMITTER_NAME: "Founder Co", GIT_COMMITTER_EMAIL: "owner@founder-co.test" };
  for (const args of [["-C", seed, "init", "-q", "-b", "main"], ["-C", seed, "add", "-A"], ["-C", seed, "commit", "-q", "-m", "ledger: divide"],
    ["clone", "-q", "--bare", seed, remote], ["clone", "-q", remote, checkout]]) {
    const r = spawnSync("git", args, { env, encoding: "utf8" });
    if (r.status !== 0) throw new Error(`fixture: git ${args.join(" ")}: ${r.stderr}`);
  }
  const red = spawnSync("python3", ["-m", "unittest", "discover", "-s", "tests", "-q"], { cwd: checkout, encoding: "utf8" });
  if (red.status === 0) throw new Error("fixture: the test passes at base — a mission on it would prove nothing");
  return { checkout, remote };
}

function workerEnv(work) {
  const home = join(work, "worker-home");
  mkdirSync(home, { recursive: true });
  writeFileSync(join(home, ".gitconfig"), "[user]\n\tname = E2E Worker\n\temail = worker@founder-co.test\n");
  const env = { ...process.env };
  delete env.CLAUDE_CODE_SESSION_ID;
  delete env.CLAUDE_CODE_REMOTE_SESSION_ID;
  return {
    ...env,
    HOME: home,
    MORNING_HOME: join(work, "morning-home"),
    MORNING_CREDENTIAL_STORE: "file",
    STWIN_ALLOW_SAME_UID_PARTICIPANT: "1",
    STWIN_PARTICIPANT_SAME_UID: "1",
  };
}

function runChild(cmd, args, opts, timeoutMs) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { ...opts, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    child.stdout.on("data", (d) => { out += d; });
    child.stderr.on("data", (d) => { out += d; });
    const t = setTimeout(() => { try { child.kill("SIGTERM"); } catch { /* gone */ } }, timeoutMs);
    child.on("error", (e) => { clearTimeout(t); resolve({ code: "spawn-error", out: `${out}\n${e.message}` }); });
    child.on("exit", (code, signal) => { clearTimeout(t); resolve({ code: code ?? signal, out }); });
  });
}

async function signIn(page, plane, password) {
  await page.goto(`${plane.office_url}/login`, { waitUntil: "networkidle" });
  await page.fill("#email", plane.founder_email);
  await page.click("text=Use password instead");
  await page.fill("#password", password);
  await page.click("button:has-text('Sign in')");
  await page.waitForURL((u) => !u.pathname.startsWith("/login"), { timeout: 60_000 });
}

async function sessionToken(page) {
  return page.evaluate(() => {
    for (const k of Object.keys(localStorage)) {
      if (/^sb-.*-auth-token$/.test(k)) {
        try { return JSON.parse(localStorage.getItem(k)).access_token; } catch { /* next */ }
      }
    }
    return null;
  });
}

async function plane(fn, body, token, P) {
  const res = await fetch(`${P.functions_url}/${fn}`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, apikey: P.anon_key, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const t = await res.text();
  let json = {};
  try { json = JSON.parse(t); } catch { /* not json */ }
  return { status: res.status, body: json, text: t };
}

async function openView(page, P, view, extra = "") {
  await page.goto(`${P.office_url}/os?view=${view}${extra}`, { waitUntil: "networkidle" });
  await page.waitForTimeout(2500);
}

/** No horizontal page scroll at the current viewport. */
const overflowX = (page) => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);

export async function runJourneys({ root, morningBin, out, rec, chromium, executablePath }) {
  const P = JSON.parse(readFileSync(join(root, ".selfhost", "plane.json"), "utf8"));
  for (const k of ["api_url", "functions_url", "office_url"]) {
    const h = new URL(P[k]).hostname;
    if (!["127.0.0.1", "localhost", "::1"].includes(h)) throw new Error(`HARNESS: plane.json ${k} is not loopback (${P[k]}) — refusing`);
  }
  const PASSWORD = readFileSync(join(root, ".selfhost", "founder-password"), "utf8").trim();
  const work = join(out, "work");
  mkdirSync(work, { recursive: true });
  const fixture = makeFixture(work);
  const wenv = workerEnv(work);
  const ctx = { P, mission: {}, agent: {} };

  const browser = await chromium.launch({ executablePath });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const page = await context.newPage();
  const consoleErrors = [];
  page.on("console", (m) => { if (m.type() === "error") consoleErrors.push(`${page.url()} :: ${m.text()}`); });

  try {
    /* ── signed out ─────────────────────────────────────────────────── */
    await rec.step("not-found", "a 404 page for an address that is not a door", page, async () => {
      await page.goto(`${P.office_url}/no-such-room-e2e`, { waitUntil: "networkidle" });
      const t = await text(page);
      return has(t, /404/) && has(t, /no-such-room-e2e/) && has(t, /Go to the office/)
        ? pass("404 page names the address and offers 'Go to the office'")
        : fail(t.slice(0, 300));
    });

    await rec.step("login-page", "the sign-in door says what this plane offers", page, async () => {
      await page.goto(`${P.office_url}/login`, { waitUntil: "networkidle" });
      const t = await text(page);
      const google = await page.locator("button:has-text('Continue with Google')").count();
      const devToken = await page.locator("summary", { hasText: "Dev: paste access token" }).count();
      ctx.loginText = t;
      if (!has(t, /Invite-only/i)) return fail(`no invite-only statement: ${t.slice(0, 200)}`);
      if (devToken) return fail("'Dev: paste access token' is offered on the self-host office's login page — a developer's door, shown to a stranger");
      return google
        ? fail("'Continue with Google' is offered on a self-host plane where no Google provider is configured (selfhost does not configure one)")
        : pass("invite-only statement, no unconfigured provider offered, no developer's token door");
    });

    await rec.step("google-door", "pressing 'Continue with Google' on this plane", page, async () => {
      const btn = page.locator("button:has-text('Continue with Google')");
      if (!(await btn.count())) return notMeasured("no Google button on this plane");
      const [nav] = await Promise.all([
        page.waitForNavigation({ timeout: 15_000 }).catch(() => null),
        btn.click(),
      ]);
      await page.waitForTimeout(1500);
      const t = await text(page).catch(() => "");
      const where = page.url();
      writeFileSync(join(out, "google-door.txt"), `${where}\n${t}`);
      const honest = /not enabled|provider is not enabled|unsupported provider|not configured/i.test(t);
      return honest
        ? fail(`the door exists but leads to a refusal: ${where} — ${t.slice(0, 200).replace(/\s+/g, " ")}`)
        : fail(`navigated to ${where}${nav ? "" : " (no navigation)"} — ${t.slice(0, 200).replace(/\s+/g, " ")}`);
    });

    await rec.step("sign-up-uninvited", "sign up as a stranger nobody invited: refused, and says why", page, async () => {
      await page.goto(`${P.office_url}/login`, { waitUntil: "networkidle" });
      await page.fill("#email", STRANGER);
      await page.click("text=Use password instead");
      await page.fill("#password", "e2e-Stranger-pass-1234");
      const beforeLines = new Set((await text(page)).split("\n").map((l) => l.trim()));
      await page.click("button:has-text('Create account')");
      await page.waitForTimeout(3000);
      const t = await text(page);
      const users = psql(`select count(*) from auth.users where email = ${q(STRANGER)}`);
      const said = t.split("\n").map((l) => l.trim()).filter((l) => l && !beforeLines.has(l)).join(" / ").slice(0, 260);
      if (users !== "0") return fail(`an auth.users row was created for an uninvited address (count ${users})`);
      return said ? pass(`no account created (auth.users count 0); the door said: "${said}"`) : fail(`no account created, but nothing on screen said why: ${t.slice(0, 300)}`);
    });

    await rec.step("sign-in", "the founder signs in with their password", page, async () => {
      await signIn(page, P, PASSWORD);
      ctx.token = await sessionToken(page);
      if (!ctx.token) return fail(`no session after sign-in, at ${page.url()}`);
      return pass(`signed in; landed on ${new URL(page.url()).pathname}`);
    });

    /* ── onboarding / company ───────────────────────────────────────── */
    await rec.step("company", "their company exists and is theirs (one company per founder on this plane)", page, async () => {
      const listed = await plane("workspace", { action: "list" }, ctx.token, P);
      const ids = (listed.body.workspaces || []).map((w) => w.id);
      ctx.workspaceId = ids[0];
      await page.goto(`${P.office_url}/onboarding`, { waitUntil: "networkidle" });
      await page.waitForTimeout(2000);
      const landed = new URL(page.url()).pathname;
      if (ids.length !== 1 || ids[0] !== P.workspace_id) return fail(`workspace list ${JSON.stringify(ids)} vs plane ${P.workspace_id}`);
      return landed.startsWith("/onboarding/setup") || landed.startsWith("/os")
        ? pass(`one company ${ids[0].slice(0, 8)}…, opened by them first sign-in (selfhost); /onboarding forwards them to ${landed} instead of a create form`)
        : fail(`/onboarding with a company landed on ${landed}`);
    });

    await rec.step("onboarding-setup", "onboarding: the setup page tells a Linux founder the truth about the helper", page, async () => {
      await page.goto(`${P.office_url}/onboarding/setup`, { waitUntil: "networkidle" });
      await page.waitForTimeout(1500);
      const t = await text(page);
      ctx.setupText = t;
      const linuxTruth = /running on Linux/i.test(t) && /morning connect/.test(t);
      const macOnly = (t.match(/this Mac|Connect This Mac/gi) || []).length;
      return linuxTruth
        ? pass(`names Linux and the terminal path (morning connect); ${macOnly} mention(s) of the macOS helper remain`)
        : fail(t.slice(0, 300));
    });

    await rec.step("os-before-setup", "the office before any machine is connected", page, async () => {
      await openView(page, P, "brief");
      const where = new URL(page.url());
      return where.pathname.startsWith("/onboarding/setup")
        ? pass("/os?view=brief forwards to /onboarding/setup while setup is incomplete")
        : pass(`/os opens before setup (${where.pathname}${where.search})`);
    });

    /* ── connect the worker ─────────────────────────────────────────── */
    await rec.step("connect-worker", "Setup: `morning connect --api` to the LOCAL plane, approved in the office", page, async () => {
      const child = spawn(process.execPath, [morningBin, "connect", "--api", P.functions_url, "--no-browser", "--no-tty", "--label", "e2e-worker"], {
        cwd: fixture.checkout, env: wenv, stdio: ["ignore", "pipe", "pipe"],
      });
      ctx.connectPid = child.pid;
      let o = "";
      child.stdout.on("data", (d) => { o += d; });
      child.stderr.on("data", (d) => { o += d; });
      const exited = new Promise((r) => child.on("exit", (code) => r(code)));
      const by = Date.now() + 60_000;
      let code = "";
      while (!code && Date.now() < by) {
        code = o.match(/the code shows\s+(\S+)/)?.[1] || "";
        await new Promise((r) => setTimeout(r, 250));
      }
      writeFileSync(join(out, "connect.log"), o);
      if (!code) { try { child.kill("SIGTERM"); } catch { /* gone */ } return fail(`no code from morning connect: ${o.slice(-400)}`); }
      const link = o.match(/https?:\/\/localhost:\d+\/\S+/)?.[0];
      ctx.connectSaysMac = /\bthis Mac\b|Mac-[A-Z0-9]{4}/.test(o);
      if (!link || !link.startsWith(P.office_url)) { try { child.kill("SIGTERM"); } catch { /* gone */ } return fail(`approval link is not the local office: ${link}`); }
      await page.goto(link, { waitUntil: "networkidle" });
      const codeInput = page.locator("form input").first();
      if (await codeInput.count()) {
        if (!(await codeInput.inputValue())) await codeInput.fill(code);
        const check = page.locator("button:has-text('Check code')");
        if (await check.count()) await check.click();
      }
      await page.waitForSelector("text=Approve this machine", { timeout: 60_000 });
      const approveText = await text(page);
      writeFileSync(join(out, "approve-page.txt"), approveText);
      await page.click("button:has-text('Approve this machine')");
      const exit = await Promise.race([exited, new Promise((r) => setTimeout(() => r("timeout"), 120_000))]);
      writeFileSync(join(out, "connect.log"), o);
      const linked = o.match(/Linked to workspace (\S+)/)?.[1] || "";
      await page.waitForTimeout(1500);
      if (exit !== 0 || linked !== P.workspace_id) return fail(`morning connect exit ${exit}, linked '${linked}': ${o.slice(-300)}`);
      const cloud = JSON.parse(readFileSync(join(wenv.MORNING_HOME, "cloud.json"), "utf8"));
      const api = String(cloud.api_base || cloud.api || "");
      if (api !== P.functions_url) return fail(`worker linked to ${api}, not the local plane`);
      return pass(`code ${code} approved on ${new URL(link).pathname}; worker linked to ${linked.slice(0, 8)}… at ${api}${ctx.connectSaysMac ? " — but morning's prompt calls this Linux machine a Mac" : ""}`);
    });

    await rec.step("connect-copy", "the worker's own words on a Linux machine", null, async () => {
      if (ctx.connectSaysMac === undefined) return notMeasured("connect did not run");
      return ctx.connectSaysMac
        ? fail("`morning connect` on Linux prints 'this Mac' / 'Mac-XXXX' (see connect.log)")
        : pass("no Mac wording on Linux");
    });

    await rec.step("register-repo", "Setup: register their repository by name", page, async () => {
      await page.goto(`${P.office_url}/onboarding/setup?classic=1`, { waitUntil: "networkidle" });
      await page.waitForTimeout(1500);
      let input = page.locator("input[placeholder='owner/name']").first();
      if (!(await input.count())) {
        await openView(page, P, "connections");
        input = page.locator("input[aria-label='Repository owner/name']").first();
      }
      if (!(await input.count())) {
        const sum = page.locator("summary", { hasText: /repo|by name/i }).first();
        if (await sum.count()) await sum.click();
        input = page.locator("input[placeholder*='owner/']").first();
      }
      if (!(await input.count())) return fail(`no repository field on ${page.url()}`);
      await input.fill(REPO_ID);
      await page.locator("button:has-text('Register repo'), button:has-text('Register repository')").first().click();
      await page.waitForTimeout(2500);
      const t = await text(page);
      const row = psql(`select count(*) from public.repositories where workspace_id = ${q(P.workspace_id)} and lower(full_name) = ${q(REPO_ID)}`);
      return row === "1"
        ? pass(`registered on ${new URL(page.url()).pathname}; repositories row present; screen: "${snippet(t, /Registered|ledger/i)}"`)
        : fail(`no repositories row (count ${row}); screen: ${snippet(t, /regist|error|fail/i, 240) || t.slice(0, 200)}`);
    });

    /* ── Brief ──────────────────────────────────────────────────────── */
    await rec.step("brief", "Brief opens with the machine connected", page, async () => {
      await openView(page, P, "brief");
      const where = new URL(page.url());
      const t = await text(page);
      ctx.briefText = t;
      if (!where.pathname.startsWith("/os")) return fail(`still forwarded to ${where.pathname}`);
      const err = snippet(t, /could not load|something went wrong|error/i);
      return err ? fail(`Brief shows an error: "${err}"`) : pass(`Brief renders: "${t.split("\n").filter(Boolean).slice(0, 6).join(" · ").slice(0, 200)}"`);
    });

    /* ── People / hire ──────────────────────────────────────────────── */
    await rec.step("hire-roles", "People → Hire: the role list the dialog offers", page, async () => {
      await openView(page, P, "employees");
      await page.locator("button:has-text('Hire')").first().click();
      await page.waitForSelector("[aria-label='Hire'] .hire-opt", { timeout: 15_000 });
      const depts = await page.locator("[aria-label='Hire'] .hire-opt h4").allInnerTexts();
      const roles = {};
      for (let i = 0; i < depts.length; i += 1) {
        await page.locator("[aria-label='Hire'] .hire-opt").nth(i).click();
        await page.waitForTimeout(300);
        const r = await page.locator("[aria-label='Hire'] .hire-opt h4").allInnerTexts();
        roles[depts[i]] = r;
        const back = page.locator("[aria-label='Hire']").getByRole("button", { name: "Back", exact: true });
        if (await back.count()) await back.click(); else break;
        await page.waitForTimeout(200);
      }
      ctx.roles = roles;
      writeFileSync(join(out, "hire-roles.json"), `${JSON.stringify(roles, null, 2)}\n`);
      const total = Object.values(roles).reduce((n, r) => n + r.length, 0);
      const rosterDir = join(packageDir("morning", root), "employees", "agents");
      let roster = null;
      try { roster = spawnSync("sh", ["-c", `ls -1 "${rosterDir}" | grep -c '\\.md$'`], { encoding: "utf8" }).stdout.trim(); } catch { /* none */ }
      ctx.rosterCount = roster;
      return total > 0
        ? pass(`${depts.length} departments, ${total} roles offered (morning's roster: ${roster ?? "UNKNOWN"} role files) — ${depts.join(", ")}`)
        : fail(`no roles: ${JSON.stringify(roles)}`);
    });

    await rec.step("hire", "hire a Backend Engineer named Dana on their repository", page, async () => {
      await openView(page, P, "employees");
      await page.locator("button:has-text('Hire')").first().click();
      await page.waitForSelector("[aria-label='Hire'] .hire-opt", { timeout: 15_000 });
      await page.locator("[aria-label='Hire'] .hire-opt", { hasText: /Engineering/ }).first().click();
      await page.locator("[aria-label='Hire'] .hire-opt", { hasText: /Backend Engineer/ }).first().click();
      await page.click("[aria-label='Hire'] button:has-text('Continue')");
      await page.fill("#hire-name", "Dana");
      await page.fill("#hire-mission", "Own the ledger's correctness: divide() must refuse to divide by zero.");
      const repoField = page.locator("#hire-repo");
      if (await repoField.count()) {
        const tag = await repoField.evaluate((el) => el.tagName);
        if (tag === "SELECT") {
          const opts = await repoField.locator("option").allInnerTexts();
          const pick = opts.find((o) => o.toLowerCase().includes(REPO_ID));
          if (pick) await repoField.selectOption({ label: pick });
        } else {
          await repoField.fill(REPO_ID);
        }
      }
      await page.click("[aria-label='Hire'] button:has-text('Review offer')");
      await page.waitForTimeout(500);
      await page.locator("[aria-label='Hire'] button", { hasText: /^Hire/ }).last().click();
      await page.waitForTimeout(3000);
      const t = await text(page);
      const row = psql(`select id || '|' || coalesce(roster_slug,'') || '|' || coalesce(executor_uri,'') from public.agents where workspace_id = ${q(P.workspace_id)} and display_name = 'Dana' order by created_at desc limit 1`);
      if (!row) return fail(`no agents row for Dana; screen: ${snippet(t, /Dana|error|fail/i, 240)}`);
      const [id, slug, exec] = row.split("|");
      ctx.agent = { id, slug, exec };
      return pass(`agents row ${id.slice(0, 8)}… roster_slug='${slug}' executor='${exec}'; screen: "${snippet(t, /joined|Dana/i, 200)}"`);
    });

    await rec.step("people", "People lists the new hire", page, async () => {
      await openView(page, P, "employees");
      const t = await text(page);
      return /Dana/.test(t) ? pass(`People shows Dana: "${snippet(t, /Dana/, 160)}"`) : fail(t.slice(0, 300));
    });

    /* ── Chief of Staff chat ────────────────────────────────────────── */
    const objectives = () => Number(psql(`select count(*) from public.objectives where workspace_id = ${q(P.workspace_id)}`));
    const askElena = async (msg, { chip = false } = {}) => {
      await openView(page, P, "brief");
      const rail = page.locator("[aria-label='Chief of Staff']");
      const box = rail.locator("textarea, input[placeholder='Ask the office']").first();
      if (!(await box.count())) throw new Error("no Chief of Staff input on the Brief");
      const before = await rail.innerText();
      if (chip) {
        await rail.locator("button", { hasText: /^Objective…$/ }).first().click();
        const pre = await box.inputValue();
        await box.fill(`${pre}${msg}`);
      } else {
        await box.fill(msg);
      }
      const sent = await box.inputValue();
      await box.press("Enter");
      await page.waitForTimeout(10_000);
      const after = await rail.innerText();
      const beforeLines = new Set(before.split("\n").map((l) => l.trim()));
      const added = after.split("\n").map((l) => l.trim()).filter((l) => l && !beforeLines.has(l)).join(" / ");
      return { sent, added };
    };

    await rec.step("chief-of-staff-plain", "Chief of Staff chat: an objective in plain words ('New objective: …')", page, async () => {
      const b0 = objectives();
      const { sent, added } = await askElena("New objective: the ledger must never divide by zero, by the end of this week.");
      writeFileSync(join(out, "chief-of-staff-plain.txt"), `${sent}\n---\n${added}\n`);
      const b1 = objectives();
      if (!added) return fail("nothing new appeared in the rail within 10 s");
      if (b1 > b0) return pass(`objectives ${b0} → ${b1}; Elena: "${added.slice(0, 240)}"`);
      const pointsAtForm = /Objective:/.test(added);
      return fail(`no objective created (${b0} → ${b1}), and the reply ${pointsAtForm ? "names" : "does not name"} the 'Objective:' form that would: "${added.slice(0, 260)}"`);
    });

    await rec.step("chief-of-staff", "Chief of Staff chat: the 'Objective…' chip, then the objective and its done-when", page, async () => {
      const b0 = objectives();
      const { sent, added } = await askElena("the ledger never divides by zero / done when: tests/test_math.py passes", { chip: true });
      writeFileSync(join(out, "chief-of-staff.txt"), `${sent}\n---\n${added}\n`);
      const b1 = objectives();
      const row = psql(`select statement || ' | ' || coalesce(target,'') from public.objectives where workspace_id = ${q(P.workspace_id)} order by created_at desc limit 1`);
      return b1 > b0
        ? pass(`sent "${sent}"; objectives ${b0} → ${b1}; row: ${row}; Elena: "${added.slice(0, 200)}"`)
        : fail(`sent "${sent}"; no objective row (${b0} → ${b1}); Elena: "${added.slice(0, 260)}"`);
    });

    /* ── a mission from the office, and the worker that refuses it under --demo ── */
    await rec.step("mission-from-chat", "People → Dana: instruct a mission with the repo-tests bar", page, async () => {
      await openView(page, P, "employees");
      await page.locator("text=Dana").first().click();
      await page.waitForTimeout(2500);
      const sel = page.locator("select").last();
      if (!(await sel.count())) return fail("no 'How will we know it is done?' choice on Dana's chat");
      const opts = await sel.locator("option").allInnerTexts();
      ctx.barOptions = opts;
      const bar = opts.find((o) => /own tests pass/i.test(o));
      if (!bar) return fail(`no repo-tests bar among: ${opts.join(" | ")}`);
      await sel.selectOption({ label: bar });
      const box = page.locator("input[placeholder^='Instruct'], textarea[placeholder^='Instruct']").first();
      await box.fill("Make divide() raise ValueError on a zero divisor so tests/test_math.py passes; do not edit any test file.");
      await box.press("Enter");
      await page.waitForTimeout(6000);
      const t = await text(page);
      const row = psql(`select id || '|' || coalesce(executor,'') || '|' || status from public.missions where workspace_id = ${q(P.workspace_id)} order by created_at desc limit 1`);
      if (!row) return fail(`no mission row; screen: ${snippet(t, /queued|mission|error|could not/i, 300)}`);
      const [id, exec, status] = row.split("|");
      ctx.mission.ui = { id, exec, status };
      return pass(`mission ${id.slice(0, 8)}… executor=${exec} status=${status}; screen: "${snippet(t, /Queued|Nothing has claimed|Done when/i, 220)}"`);
    });

    await rec.step("worker-offline", "error state: a mission with no worker running says nobody has claimed it", page, async () => {
      if (!ctx.mission.ui) return notMeasured("no office mission to open");
      await openView(page, P, "mission", `&id=${ctx.mission.ui.id}`);
      const t = await text(page);
      writeFileSync(join(out, "mission-ui-waiting.txt"), t);
      const said = snippet(t, /Nothing has claimed|not claimed|waiting|offline|no worker/i, 200);
      const fakePass = /\bPASS\b|VERIFIED\b/.test(t) && !/UNVERIFIED/.test(t);
      if (fakePass) return fail("an unclaimed mission shows PASS/VERIFIED");
      return said ? pass(`"${said}"`) : fail(t.slice(0, 300));
    });

    await rec.step("demo-refuses-real-executor", "the scripted worker refuses to close the office's cli://claude-code mission", null, async () => {
      if (!ctx.mission.ui) return notMeasured("no office mission");
      if (/script/.test(ctx.mission.ui.exec)) return notMeasured(`the office mission is already ${ctx.mission.ui.exec}`);
      const r = await runChild(process.execPath, [morningBin, "watch", "--once", "--demo", "--repo", fixture.checkout, "--interval", "2"],
        { cwd: fixture.checkout, env: wenv }, 120_000);
      writeFileSync(join(out, "watch-demo-refuse.log"), r.out);
      const status = psql(`select status from public.missions where id = ${q(ctx.mission.ui.id)}`);
      const refused = /cannot claim cli:\/\/claude-code|demo refuses|use a real worker/i.test(r.out);
      return refused && status !== "succeeded"
        ? pass(`morning watch --demo exit ${r.code}: "${snippet(r.out, /cannot claim|demo refuses|use a real worker/i, 160)}"; mission status ${status}`)
        : fail(`exit ${r.code}, mission status ${status}: ${r.out.slice(-400)}`);
    });

    await rec.step("mission-scripted", "a scripted mission (cli://script), started with their session through start_machine_mission", null, async () => {
      if (!ctx.agent.id) return notMeasured("no agent");
      const start = await plane("workspace", {
        action: "start_machine_mission", goal: "divide() must refuse to divide by zero — make the failing test pass without touching the tests",
        repo: REPO_ID, agent_id: ctx.agent.id, executor: "cli://script", done_when: { verifier: "repo-tests" },
      }, ctx.token, P);
      const id = String(start.body.mission_id || "");
      if (start.status !== 200 || !id) return fail(`${start.status} ${start.text.slice(0, 300)}`);
      ctx.mission.script = { id };
      return pass(`mission ${id.slice(0, 8)}… queued (API, not UI: the office offers no scripted executor)`);
    });

    await rec.step("worker-claims", "the worker claims and runs it — SCRIPTED executor, not a model", null, async () => {
      if (!ctx.mission.script) return notMeasured("no scripted mission");
      const r = await runChild(process.execPath, [morningBin, "watch", "--once", "--demo", "--repo", fixture.checkout, "--interval", "2"],
        { cwd: fixture.checkout, env: wenv }, 600_000);
      writeFileSync(join(out, "watch-demo.log"), r.out);
      const id = ctx.mission.script.id;
      const claimed = r.out.includes(`Claimed ${id}`);
      const verdict = psql(`select coalesce(passed::text,'null') || '|' || coalesce(unbound::text,'null') from public.verdicts where mission_id = ${q(id)} order by created_at desc limit 1`);
      ctx.mission.script.verdict = verdict;
      ctx.mission.script.officeLink = r.out.match(/Office: (\S+)/)?.[1] || "";
      if (!claimed) return fail(`exit ${r.code}; not claimed: ${r.out.slice(-500)}`);
      return verdict === "true|false"
        ? pass(`exit ${r.code}; Claimed ${id.slice(0, 8)}…; verdicts row passed=true, bound; office link ${ctx.mission.script.officeLink || "none printed"}`)
        : fail(`exit ${r.code}; claimed; verdict row '${verdict || "none"}': ${r.out.slice(-400)}`);
    });

    await rec.step("mission-page", "Work → the mission page: status, ledger, verdict area", page, async () => {
      if (!ctx.mission.script) return notMeasured("no scripted mission");
      await openView(page, P, "mission", `&id=${ctx.mission.script.id}`);
      await page.waitForTimeout(2000);
      const t = await text(page);
      writeFileSync(join(out, "mission-page.txt"), t);
      ctx.missionPageText = t;
      const status = snippet(t, /Status\s*\n?[^\n]*/i, 80);
      const pieces = {
        status: /Status\s+Done · PASS/.test(t),
        verdict: /Verdict\s+PASS/.test(t),
        ledger: /Phase → COMPLETED/.test(t) && /Bound ledger head/.test(t),
      };
      return pieces.status && pieces.verdict && pieces.ledger
        ? pass(`"${status}"; verdict "${snippet(t, /Verdict\s+PASS/, 120)}"; ledger steps through Phase → COMPLETED, bound head cited`)
        : fail(`${JSON.stringify(pieces)} — "${snippet(t, /Status|Verdict|UNVERIFIED/i, 260)}"`);
    });

    await rec.step("mission-owner", "the mission page names the employee it was given to (Dana)", page, async () => {
      const t = ctx.missionPageText;
      if (!t) return notMeasured("mission page not read");
      const header = /UNASSIGNED/.test(t);
      const owner = snippet(t, /Owner\s+\S+/, 40);
      return !header && /Dana/.test(t)
        ? pass(`names Dana; ${owner}`)
        : fail(`mission started with agent_id=Dana; the page header reads ${header ? "UNASSIGNED" : "no name"} and "${owner}"`);
    });

    await rec.step("work", "Work lists both missions with honest states", page, async () => {
      await openView(page, P, "missions");
      const t = await text(page);
      writeFileSync(join(out, "work.txt"), t);
      const n = (t.match(/divide|zero divisor/gi) || []).length;
      return n >= 2 ? pass(`Work shows the missions (${n} mentions): "${t.split("\n").filter(Boolean).slice(0, 8).join(" · ").slice(0, 220)}"`) : fail(t.slice(0, 300));
    });

    /* ── Needs You (seeded approvals) ───────────────────────────────── */
    const seed = (question) => psql(`insert into public.approvals (workspace_id, mission_id, question, options, answered, raised_by, owner_email, workspace_member_emails, acl_epoch, kind)
      select ${q(P.workspace_id)}, ${(ctx.mission.ui || ctx.mission.script) ? q((ctx.mission.ui || ctx.mission.script).id) : "null"}, ${q(question)}, array['approve','deny'], false, 'super-agent', w.owner_email,
             coalesce(w.member_emails, array[w.owner_email]), coalesce(w.acl_epoch,0), 'judgment'
        from public.workspaces w where w.id = ${q(P.workspace_id)} returning id`).split("\n")[0];

    await rec.step("needs-you-seed", "Needs You: three approvals SEEDED with psql (not raised by a worker)", null, async () => {
      ctx.appr = {};
      for (const k of ["approve", "deny", "talk"]) ctx.appr[k] = seed(`E2E ${k}: may Dana push the divide() fix to main?`);
      return Object.values(ctx.appr).every(Boolean) ? pass(`seeded ${Object.values(ctx.appr).map((s) => s.slice(0, 8)).join(", ")}`) : fail(JSON.stringify(ctx.appr));
    });

    for (const [k, label, re] of [["approve", "Approve", /^Approve$/], ["deny", "Deny", /^Deny$/]]) {
      await rec.step(`needs-you-${k}`, `Needs You → ${label}`, page, async () => {
        if (!ctx.appr?.[k]) return notMeasured("not seeded");
        await openView(page, P, "decisions");
        const card = page.locator("article", { hasText: `E2E ${k}:` }).first();
        if (!(await card.count())) return fail(`the seeded card is not in Needs You: ${(await text(page)).slice(0, 300)}`);
        await card.locator("button", { hasText: re }).first().click();
        await page.waitForTimeout(3000);
        const row = psql(`select answered::text || '|' || coalesce(answer,'') || '|' || coalesce(answered_by,'') from public.approvals where id = ${q(ctx.appr[k])}`);
        const gone = !(await page.locator("article", { hasText: `E2E ${k}:` }).count());
        return row.startsWith("true|") && row.includes(k)
          ? pass(`row ${row}; card ${gone ? "left the queue" : "still shown"}`)
          : fail(`row ${row}; card ${gone ? "gone" : "still shown"}`);
      });
    }

    await rec.step("needs-you-talk", "Needs You → Talk to <owner>: opens the owner's chat with a draft", page, async () => {
      if (!ctx.appr?.talk) return notMeasured("not seeded");
      await openView(page, P, "decisions");
      const card = page.locator("article", { hasText: "E2E talk:" }).first();
      if (!(await card.count())) return fail("the seeded card is not in Needs You");
      const btn = card.locator("button", { hasText: /^Talk to/ }).first();
      if (!(await btn.count())) return fail(`no Talk to button on the card: ${(await card.innerText()).slice(0, 300)}`);
      const label = await btn.innerText();
      await btn.click();
      await page.waitForTimeout(2500);
      const box = await readOwnerDraft(page);
      return needsYouTalkVerdict({ owner: "Dana", label, url: page.url(), pageText: await text(page), ...box });
    });

    /* ── Settings / billing ─────────────────────────────────────────── */
    await rec.step("settings", "Settings opens; its tabs answer", page, async () => {
      await page.goto(`${P.office_url}/settings`, { waitUntil: "networkidle" });
      await page.waitForTimeout(2000);
      const t = await text(page);
      const tabs = ["General", "Profile", "Connections", "Plan", "Team"].filter((x) => t.includes(x));
      return tabs.length === 5 ? pass(`tabs: ${tabs.join(", ")}`) : fail(`tabs present: ${tabs.join(", ")}`);
    });

    await rec.step("billing", "Plan (billing) without Stripe keys: no fake price, no checkout, says Stripe is not configured", page, async () => {
      await page.goto(`${P.office_url}/settings?tab=plan`, { waitUntil: "networkidle" });
      const tab = page.locator("button, a", { hasText: /^Plan$/ }).first();
      if (await tab.count()) await tab.click();
      await page.waitForTimeout(2500);
      const t = await text(page);
      writeFileSync(join(out, "billing.txt"), t);
      const price = t.match(/[$€£]\s?\d+/);
      const checkout = await page.locator("button, a", { hasText: /checkout|upgrade|subscribe|buy/i }).count();
      const honest = /Stripe is not configured|not configured/i.test(t);
      if (price) return fail(`a price is shown: "${snippet(t, /[$€£]\s?\d+/, 160)}"`);
      if (checkout) return fail(`${checkout} checkout/upgrade control(s) shown without Stripe: "${snippet(t, /checkout|upgrade|subscribe|buy/i, 160)}"`);
      return honest ? pass(`"${snippet(t, /not configured/i, 200)}"`) : fail(`does not say Stripe is unconfigured: "${t.slice(0, 300)}"`);
    });

    await rec.step("billing-success", "/billing-success opened directly does not claim a payment", page, async () => {
      await page.goto(`${P.office_url}/billing-success`, { waitUntil: "networkidle" });
      await page.waitForTimeout(2500);
      const t = await text(page);
      writeFileSync(join(out, "billing-success.txt"), t);
      const claims = /payment (was )?(successful|received|complete)|you('| a)re (now )?(on|subscribed)|thank you for (your )?(purchase|subscribing)|welcome to pro/i.test(t);
      return claims ? fail(`claims a payment: "${snippet(t, /payment|subscribed|thank you|welcome/i, 200)}"`) : pass(`"${t.split("\n").filter(Boolean).slice(0, 4).join(" · ").slice(0, 220)}"`);
    });

    /* ── error state: the plane down ────────────────────────────────── */
    const planeDown = async (mode) => {
      const verb = mode === "hung" ? ["pause", "unpause"] : ["stop", "start"];
      const p = spawnSync("docker", [verb[0], KONG], { encoding: "utf8" });
      if (p.status !== 0) return notMeasured(`could not ${verb[0]} ${KONG}: ${p.stderr}`);
      try {
        await page.goto(`${P.office_url}/os?view=brief`, { waitUntil: "domcontentloaded" });
        await page.waitForTimeout(30_000);
        const t = await text(page);
        writeFileSync(join(out, `plane-${mode}.txt`), t);
        const said = snippet(t, /could not reach|can't reach|cannot reach|not answering|unreachable|offline|failed to fetch|try again|network|not responding/i, 220);
        if (t.replace(/\s/g, "").length < 40) return fail("blank page while the plane is down");
        return said ? pass(`after 30 s: "${said}"`) : fail(`after 30 s, no statement that the plane is unreachable: "${t.slice(0, 260).replace(/\s+/g, " ")}"`);
      } finally {
        spawnSync("docker", [verb[1], KONG], { encoding: "utf8" });
        const by = Date.now() + 60_000;
        while (Date.now() < by) {
          const h = await fetch(`${P.functions_url}/health`).then((r) => r.status).catch(() => 0);
          if (h === 200) break;
          await new Promise((r) => setTimeout(r, 1000));
        }
      }
    };
    await rec.step("plane-down", "error state: the control plane is down (API gateway stopped: connection refused)", page, () => planeDown("down"));
    await rec.step("plane-hung", "error state: the control plane hangs (API gateway paused: connections never answer)", page, () => planeDown("hung"));

    /* ── mobile ─────────────────────────────────────────────────────── */
    const storage = await context.storageState();
    const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, storageState: storage });
    const mp = await phone.newPage();
    for (const [view, label, re] of [["brief", "Brief", /Brief|Today|Good/i], ["employees", "People", /Dana/], ["decisions", "Needs You", /Needs You|E2E talk|nothing/i]]) {
      await rec.step(`mobile-${view}`, `phone 390x844: ${label}`, mp, async () => {
        await openView(mp, P, view);
        const t = await text(mp);
        const ox = await overflowX(mp);
        const where = new URL(mp.url()).pathname;
        if (!where.startsWith("/os")) return fail(`forwarded to ${where}`);
        if (ox > 1) return fail(`horizontal page scroll: scrollWidth exceeds the viewport by ${ox}px`);
        return re.test(t) ? pass(`renders, no horizontal scroll (overflow ${ox}px)`) : fail(`content missing: ${t.slice(0, 200)}`);
      });
    }
    await phone.close();

    /* ── sign out ───────────────────────────────────────────────────── */
    await rec.step("sign-out-door", "the office (/os) offers a sign-out door", page, async () => {
      await openView(page, P, "brief");
      const n = await page.locator("button:has-text('Sign out'), a:has-text('Sign out')").count();
      return n ? pass(`${n} sign-out control(s) on /os`) : fail("no 'Sign out' anywhere on /os; it lives only in Settings → Profile");
    });

    await rec.step("sign-out", "sign out (Settings → Profile), and the office is closed behind them", page, async () => {
      await page.goto(`${P.office_url}/settings`, { waitUntil: "networkidle" });
      await page.locator("button, a", { hasText: /^Profile$/ }).first().click();
      await page.waitForTimeout(800);
      await page.locator("button:has-text('Sign out')").first().click();
      await page.waitForTimeout(2500);
      const tokenAfter = await sessionToken(page);
      await page.goto(`${P.office_url}/os?view=brief`, { waitUntil: "networkidle" });
      await page.waitForTimeout(2000);
      const where = new URL(page.url()).pathname;
      return !tokenAfter && where.startsWith("/login")
        ? pass(`session cleared; /os forwards to ${where}`)
        : fail(`token after sign-out: ${tokenAfter ? "still present" : "cleared"}; /os → ${where}`);
    });
  } finally {
    writeFileSync(join(out, "console-errors.txt"), `${consoleErrors.join("\n")}\n`);
    await browser.close();
  }
  return ctx;
}
