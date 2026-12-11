/**
 * Shared pieces of the Company OS browser journey (e2e/company-os/).
 *
 * Every step records ONE of PASS / FAIL / NOT_MEASURED, the observable it was
 * decided on, and a screenshot. A step that throws is FAIL with the error, not
 * a crash of the run: one broken door must not hide the state of the others.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** DOCKER_ABSENT is the name the refusal carries; the README and the guard test name it too. */
export const DOCKER_ABSENT = "DOCKER_ABSENT";

/**
 * Docker is required (the plane is a local Supabase stack). Returns null when
 * the CLI is on PATH and the daemon answers, else the reason. `docker` missing
 * from PATH and a daemon that does not answer are both refusals, never a skip.
 */
export function dockerAbsence({ env = process.env } = {}) {
  const r = spawnSync("docker", ["info", "--format", "{{.ServerVersion}}"], { env, encoding: "utf8", timeout: 20_000 });
  if (r.error && r.error.code === "ENOENT") return "the `docker` command is not on PATH";
  if (r.error) return `\`docker info\` could not run: ${r.error.message}`;
  if (r.status !== 0 || !String(r.stdout).trim()) {
    return `\`docker info\` exited ${r.status}: the Docker daemon is not answering (${String(r.stderr).trim().split("\n")[0] || "no output"})`;
  }
  return null;
}

export class Recorder {
  constructor(outDir) {
    this.outDir = outDir;
    this.shots = join(outDir, "screenshots");
    mkdirSync(this.shots, { recursive: true });
    this.steps = [];
    this.n = 0;
  }

  /**
   * Run one journey step. `fn` returns { status, observed } or throws.
   * `page` is screenshotted after the step whatever its outcome.
   */
  async step(id, title, page, fn) {
    this.n += 1;
    const shot = `${String(this.n).padStart(2, "0")}-${id}.png`;
    let status = "FAIL";
    let observed = "";
    const t0 = Date.now();
    try {
      const r = await fn();
      status = r?.status || "FAIL";
      observed = String(r?.observed ?? "");
    } catch (e) {
      status = "FAIL";
      observed = `threw: ${String(e?.message || e).split("\n").slice(0, 3).join(" ")}`;
    }
    let shotPath = null;
    if (page) {
      try {
        await page.screenshot({ path: join(this.shots, shot), fullPage: true });
        shotPath = `screenshots/${shot}`;
      } catch { /* the page is gone; recorded as no screenshot */ }
    }
    const rec = { n: this.n, id, title, status, observed, screenshot: shotPath, ms: Date.now() - t0 };
    this.steps.push(rec);
    process.stdout.write(`  ${status === "PASS" ? "✓" : status === "FAIL" ? "✗" : "·"} ${status.padEnd(12)} ${id} — ${title}\n`
      + (observed ? `      ${observed.slice(0, 400).replace(/\n/g, " ")}\n` : ""));
    return rec;
  }

  write(meta) {
    const counts = { PASS: 0, FAIL: 0, NOT_MEASURED: 0 };
    for (const s of this.steps) counts[s.status] = (counts[s.status] || 0) + 1;
    writeFileSync(join(this.outDir, "results.json"), `${JSON.stringify({ ...meta, counts, steps: this.steps }, null, 2)}\n`);
    const rows = this.steps.map((s) => `| ${s.n} | ${s.id} | ${s.title.replace(/\|/g, "/")} | **${s.status}** | ${s.observed.replace(/\|/g, "/").replace(/\n/g, " ").slice(0, 500)} | ${s.screenshot ? `[png](${s.screenshot})` : "—"} |`);
    writeFileSync(join(this.outDir, "results.md"), [
      `# Company OS browser journey — ${meta.finished_at}`,
      "",
      `heads: ${Object.entries(meta.heads || {}).map(([k, v]) => `${k} \`${v}\``).join(", ")}`,
      `executor: ${meta.executor}`,
      "",
      `PASS ${counts.PASS} · FAIL ${counts.FAIL} · NOT_MEASURED ${counts.NOT_MEASURED}`,
      "",
      "| # | step | what | verdict | observed | screenshot |",
      "|---|---|---|---|---|---|",
      ...rows,
      "",
    ].join("\n"));
    return counts;
  }
}

export const pass = (observed) => ({ status: "PASS", observed });
export const fail = (observed) => ({ status: "FAIL", observed });
export const notMeasured = (observed) => ({ status: "NOT_MEASURED", observed });

/**
 * Needs You → "Talk to <owner>": the owner's chat composer and the draft in it.
 *
 * Both chat composers are <input>: the owner's is
 * `<input aria-label="Instruct <name>">` (EmployeeChatView.jsx), Elena's is
 * `#elenaInput` (ChatRail.jsx). This read `textarea` until 2026-10-29, which
 * matched nothing, and its `.catch(() => "")` turned "no such element" into an
 * empty draft — the step failed whatever the product did. So an absent
 * composer is reported as absent (`composer: null`), never as "".
 * Its own function so test/ can drive it against markup without a stack.
 */
export const OWNER_COMPOSER = "input[aria-label^='Instruct']";
export async function readOwnerDraft(page) {
  const box = page.locator(OWNER_COMPOSER);
  if (!(await box.count())) return { composer: null, draft: "" };
  const last = box.last();
  return { composer: (await last.getAttribute("aria-label")) || "", draft: await last.inputValue() };
}

/** The needs-you-talk step's verdict from what the page showed. */
export function needsYouTalkVerdict({ owner, label, url, composer, draft }) {
  if (composer === null || composer === undefined) {
    return fail(`'${label}' → ${url}: no ${OWNER_COMPOSER} on the page — ${owner}'s chat did not open`);
  }
  if (!new RegExp(`\\b${owner}\\b`).test(composer)) {
    return fail(`'${label}' → ${url}: the composer is "${composer}", not ${owner}'s`);
  }
  return draft.length > 0
    ? pass(`'${label}' opened ${new URL(url).search} — "${composer}" holds a draft: "${draft.slice(0, 120)}"`)
    : fail(`'${label}' → ${url}: "${composer}" is open with an empty draft`);
}

export function gitHead(dir) {
  if (!existsSync(join(dir, ".git"))) return "absent";
  const r = spawnSync("git", ["-C", dir, "rev-parse", "--short=12", "HEAD"], { encoding: "utf8" });
  return r.status === 0 ? r.stdout.trim() : "unknown";
}
