/**
 * FIND EVERY PLACE A SOURCE FILE SPAWNS git — OR COULD, WITHOUT THIS SCANNER
 * BEING ABLE TO TELL.
 *
 * Used by test/a-git-spawn-goes-through-the-no-programs-helper.test.js. The
 * first version matched a list of call shapes, and the verifier (2026-10-20,
 * second pass) wrote nine it did not match: `sh -c "git …"`, a `shell: true`
 * string that does not start with git, a destructure from a namespace binding,
 * createRequire, an env fallback (`process.env.GIT || "git"`), a concatenation,
 * `import().then`, an object member, process.getBuiltinModule.
 *
 * So this one is DEFAULT-DENY. It reports three kinds of finding:
 *
 *   git          a child_process spawn whose program (or shell command, or the
 *                command a shell or exec-wrapper is handed) can be git
 *   unresolved   a spawn whose program, or shell command, it cannot evaluate —
 *                the guard's caller must allowlist it, by file and expression,
 *                with a reason
 *   unfollowed   child_process, or a spawn function taken from it, reached or
 *                used in a shape it does not follow (an unrecognised import of
 *                the module, a spawner passed as a value, `.call`, a computed
 *                member, process.binding…)
 *
 * The program argument is evaluated, not matched: string and template
 * literals, `+`, `||` / `??` / `&&`, `?:`, an identifier (every `=` that binds
 * or assigns it, and UNKNOWN if it is also bound some way without one — a
 * parameter, an import, a destructure), a member of an object literal a
 * `const` holds, and process.execPath.
 *
 * Not in reach, said rather than implied: a module name built at run time
 * (`"child_" + "process"`), eval / new Function / vm, and a spawn made by
 * another module this file imports (stwin's own verify.js and graph.js run git
 * under their own GIT_NO_PROGRAMS).
 */

export const SPAWNERS = ["spawn", "spawnSync", "execFile", "execFileSync", "exec", "execSync", "fork"];
const SHELL_ALWAYS = new Set(["exec", "execSync"]);
const SHELL = /^(?:.*\/)?(?:sh|bash|zsh|dash|ksh|mksh|fish|cmd(?:\.exe)?|powershell(?:\.exe)?|pwsh)$/i;
const WRAPPER = /^(?:.*\/)?(?:env|nice|nohup|timeout|xargs|sudo|doas|stdbuf|ionice|setsid|chrt|taskset|time|command|flock|unshare|nsenter|caffeinate|systemd-run|script|arch)$/;
const KEYWORD_BEFORE_REGEX = new Set(["return", "typeof", "case", "do", "else", "in", "of", "new", "delete", "void", "throw", "yield", "await", "instanceof"]);
const UNKNOWN = Symbol("unknown");
const MAX_DEPTH = 8;
const MAX_VALUES = 64;

/** The program `v` names, as a spawn's first argument: git, by any path, with or without args or .exe. */
export function isGitProgram(v) {
  return /^\s*(?:[^\s"']*[\\/])?git(?:\.exe)?(?:\s|$)/i.test(v);
}

const SHELL_PREFIX_WORDS = new Set(["then", "do", "else", "elif", "if", "while", "until", "!", "{", "time", "exec", "command", "builtin", "nohup", "nice", "sudo", "doas", "env", "stdbuf", "setsid", "xargs", "timeout"]);

/**
 * A shell command line `v` runs git as a command anywhere in it: first in any
 * pipeline, list or substitution (`cd x && git …`, `$(git …)`), after
 * assignments and wrappers (`GIT_DIR=x env -i git …`, `timeout 5 git …`).
 * `npm test -- --grep git` does not: there git is an argument.
 */
export function shellRunsGit(v) {
  for (const command of String(v).split(/;|&&|\|\||\||&|\$\(|\(|\)|`|\n/)) {
    const words = command.trim().split(/\s+/).map((w) => w.replace(/^["']+|["']+$/g, "")).filter(Boolean);
    const isGit = (w) => /^(?:\S*[\\/])?git(?:\.exe)?$/i.test(w);
    let k = 0;
    let wrapped = false;
    while (k < words.length) {
      const w = words[k];
      if (WRAPPER.test(w) || ["exec", "command", "builtin", "sudo", "doas"].includes(w)) wrapped = true;
      if (/^[A-Za-z_][\w]*=/.test(w) || SHELL_PREFIX_WORDS.has(w) || /^-/.test(w) || (k > 0 && /^\d+[smhd]?$/.test(w))) { k += 1; continue; }
      break;
    }
    if (k >= words.length) continue;
    if (isGit(words[k])) return true;
    // A wrapper's own operands are not parsed: any git among them counts.
    if (wrapped && words.slice(k).some(isGit)) return true;
    // `sh -c "…"`: the script is a command line of its own.
    if (SHELL.test(words[k]) && shellRunsGit(words.slice(k + 1).filter((w) => !/^-/.test(w)).join(" "))) return true;
  }
  return false;
}

/**
 * `src` twice over, both keeping every offset and newline: `code` has every
 * comment blanked; `bare` has every comment and every string, template and
 * regex BODY blanked (delimiters and `${…}` expressions kept).
 */
export function lex(src) {
  const code = src.split("");
  const bare = src.split("");
  const blank = (arr, from, to) => { for (let k = from; k < to && k < arr.length; k += 1) if (arr[k] !== "\n") arr[k] = " "; };
  const n = src.length;
  const tmpl = []; // brace depth at each open `${`
  let braces = 0;
  let inTemplate = false;
  let i = 0;
  const regexAllowed = () => {
    let j = i - 1;
    while (j >= 0 && /\s/.test(code[j])) j -= 1;
    if (j < 0) return true;
    const c = code[j];
    if (/[\w$]/.test(c)) {
      let k = j;
      while (k >= 0 && /[\w$]/.test(code[k])) k -= 1;
      return KEYWORD_BEFORE_REGEX.has(code.slice(k + 1, j + 1).join(""));
    }
    return /[(,=:[!&|?{};+\-*%<>~^]/.test(c);
  };
  while (i < n) {
    const c = src[i];
    if (inTemplate) {
      if (c === "\\") { blank(bare, i, i + 2); i += 2; continue; }
      if (c === "`") { inTemplate = false; i += 1; continue; }
      if (c === "$" && src[i + 1] === "{") { tmpl.push(braces); braces += 1; inTemplate = false; i += 2; continue; }
      blank(bare, i, i + 1);
      i += 1;
      continue;
    }
    if (c === "/" && src[i + 1] === "/") {
      const e = src.indexOf("\n", i);
      const end = e < 0 ? n : e;
      blank(code, i, end); blank(bare, i, end);
      i = end;
      continue;
    }
    if (c === "/" && src[i + 1] === "*") {
      const e = src.indexOf("*/", i + 2);
      const end = e < 0 ? n : e + 2;
      blank(code, i, end); blank(bare, i, end);
      i = end;
      continue;
    }
    if (c === "\"" || c === "'") {
      let j = i + 1;
      while (j < n && src[j] !== c && src[j] !== "\n") j += src[j] === "\\" ? 2 : 1;
      blank(bare, i + 1, j);
      i = j + 1;
      continue;
    }
    if (c === "`") { inTemplate = true; i += 1; continue; }
    if (c === "/" && regexAllowed()) {
      let j = i + 1;
      let cls = false;
      while (j < n && src[j] !== "\n") {
        if (src[j] === "\\") { j += 2; continue; }
        if (src[j] === "[") cls = true;
        else if (src[j] === "]") cls = false;
        else if (src[j] === "/" && !cls) break;
        j += 1;
      }
      blank(bare, i + 1, j);
      i = j + 1;
      while (i < n && /[a-z]/i.test(src[i])) i += 1;
      continue;
    }
    if (c === "{") braces += 1;
    if (c === "}") {
      if (tmpl.length && tmpl[tmpl.length - 1] === braces - 1) { tmpl.pop(); braces -= 1; inTemplate = true; i += 1; continue; }
      braces -= 1;
    }
    i += 1;
  }
  return { code: code.join(""), bare: bare.join(""), ended: !inTemplate && tmpl.length === 0 };
}

/**
 * Whether `src` lexed cleanly: it did not end inside a template, and every
 * bracket in what is left as code closes the one it should. A file that does
 * not is one this scanner may have read as a string, so its silence over that
 * file proves nothing.
 */
export function lexesCleanly(src) {
  const { bare, ended } = lex(src);
  if (!ended) return false;
  const stack = [];
  for (const c of bare) {
    if (OPEN[c]) stack.push(OPEN[c]);
    else if ((c === ")" || c === "]" || c === "}") && stack.pop() !== c) return false;
  }
  return stack.length === 0;
}

const OPEN = { "(": ")", "[": "]", "{": "}" };

/** The offset just past the bracket that closes the one at `at` in `bare`, or -1. */
function closeOf(bare, at) {
  const stack = [];
  for (let k = at; k < bare.length; k += 1) {
    const c = bare[k];
    if (OPEN[c]) stack.push(OPEN[c]);
    else if (c === ")" || c === "]" || c === "}") {
      if (stack.pop() !== c) return -1;
      if (!stack.length) return k + 1;
    }
  }
  return -1;
}

/** Top-level comma-separated spans of `bare.slice(from, to)`, as [start, end) offsets. */
function splitTop(bare, from, to, sep = ",") {
  const out = [];
  let depth = 0;
  let start = from;
  for (let k = from; k < to; k += 1) {
    const c = bare[k];
    if (OPEN[c]) depth += 1;
    else if (c === ")" || c === "]" || c === "}") depth -= 1;
    else if (depth === 0 && bare.startsWith(sep, k)) { out.push([start, k]); start = k + sep.length; k += sep.length - 1; }
  }
  out.push([start, to]);
  return out;
}

/** [start, end) trimmed of whitespace (as `bare` sees it). */
function trimSpan(bare, [s, e]) {
  while (s < e && /\s/.test(bare[s])) s += 1;
  while (e > s && /\s/.test(bare[e - 1])) e -= 1;
  return [s, e];
}

const lineOf = (src, at) => src.slice(0, at).split("\n").length;
const escapeRe = (s) => s.replace(/[$.*+?()[\]{}|\\^]/g, "\\$&");

function unescape(body) {
  return body.replace(/\\(u\{[0-9a-f]+\}|u[0-9a-f]{4}|x[0-9a-f]{2}|[\s\S])/gi, (_, e) => {
    if (/^u\{/i.test(e)) return String.fromCodePoint(parseInt(e.slice(2, -1), 16));
    if (/^[ux]/i.test(e) && e.length > 1) return String.fromCharCode(parseInt(e.slice(1), 16));
    return { n: "\n", t: "\t", r: "\r", 0: "\0", b: "\b", f: "\f", v: "\v" }[e] ?? (e === "\n" ? "" : e);
  });
}

/**
 * Scan one source file. Returns [{line, kind, text}] — kind "git",
 * "unresolved" (with `expr`, the program or command expression as written) or
 * "unfollowed".
 */
export function scanGitSpawns(src) {
  const { code, bare } = lex(src);
  const findings = [];
  const report = (at, kind, extra = {}) => {
    const end = Math.min(code.length, code.indexOf("\n", at) < 0 ? code.length : code.indexOf("\n", at));
    findings.push({ line: lineOf(src, at), kind, text: code.slice(at, end).trim().replace(/\s+/g, " ").slice(0, 160), ...extra });
  };

  // ---- where child_process is reached ------------------------------------
  const LIT = String.raw`["'\`](?:node:)?child_process["'\`]`;
  const LOADER = String.raw`(?:await\s+import|require|process\s*\.\s*getBuiltinModule)\s*\(\s*`;
  const direct = new Map(); // a name bound to a spawner → which spawner
  const namespaces = new Set();
  const spans = []; // [start, end) of every binding form this scanner follows
  const accounted = new Set(); // offsets of child_process literals inside a followed form
  const addParts = (list, splitter) => {
    for (const part of list.split(",")) {
      const [name, alias] = part.trim().split(splitter).map((s) => s && s.trim());
      if (!name) continue;
      if (SPAWNERS.includes(name)) direct.set(alias || name, name);
      else if (name === "default") namespaces.add(alias || name);
    }
  };
  const follow = (re, fn) => {
    for (const m of code.matchAll(re)) {
      spans.push([m.index, m.index + m[0].length]);
      const lit = m[0].search(/["'`](?:node:)?child_process["'`]/);
      if (lit >= 0) accounted.add(m.index + lit);
      fn(m);
    }
  };
  follow(new RegExp(String.raw`import\s+(?:([\w$]+)\s*,\s*)?\{([^}]*)\}\s*from\s*${LIT}`, "g"), (m) => {
    if (m[1]) namespaces.add(m[1]);
    addParts(m[2], /\s+as\s+/);
  });
  follow(new RegExp(String.raw`import\s+(?:\*\s*as\s+)?([\w$]+)\s+from\s*${LIT}`, "g"), (m) => namespaces.add(m[1]));
  follow(new RegExp(String.raw`(?:const|let|var)\s*\{([^}]*)\}\s*=\s*${LOADER}${LIT}\s*\)`, "g"), (m) => addParts(m[1], /\s*:\s*/));
  follow(new RegExp(String.raw`(?:const|let|var)\s+([\w$]+)\s*=\s*${LOADER}${LIT}\s*\)`, "g"), (m) => namespaces.add(m[1]));
  const inlineCalls = [];
  follow(new RegExp(String.raw`(?:require|import|process\s*\.\s*getBuiltinModule)\s*\(\s*${LIT}\s*\)\s*\.\s*(${SPAWNERS.join("|")})\s*\(`, "g"), (m) => {
    inlineCalls.push({ at: m.index, open: m.index + m[0].length - 1, spawner: m[1] });
  });
  for (const m of code.matchAll(/(["'`])(?:node:)?child_process\1/g)) {
    // Only a real string token: `bare` keeps its delimiters and blanks its body.
    if (bare[m.index] !== m[1]) continue;
    if (!accounted.has(m.index)) report(m.index, "unfollowed", { why: "child_process is reached in a shape this scanner does not follow" });
  }
  for (const m of bare.matchAll(/\b(?:getBuiltinModule|_linkedBinding|binding)\s*\(/g)) {
    const before = bare.slice(Math.max(0, m.index - 12), m.index);
    if (/getBuiltinModule/.test(m[0]) || /process\s*\.\s*$/.test(before)) {
      if (!spans.some(([s, e]) => m.index >= s && m.index < e)) report(m.index, "unfollowed", { why: "a builtin reached by name at run time" });
    }
  }

  // ---- aliases, to a fixpoint ---------------------------------------------
  const ident = String.raw`[A-Za-z_$][\w$]*`;
  for (let changed = true; changed;) {
    changed = false;
    const add = (set, name) => { if (!set.has(name)) { set.add(name); changed = true; } };
    const bind = (name, spawner) => { if (!direct.has(name)) { direct.set(name, spawner); changed = true; } };
    for (const [d, spawner] of [...direct]) {
      // `const run = spawnSync`, a default parameter `run = spawnSync`, a
      // reassignment, and an injected one with this as the fallback
      // (`run = opts.run || spawnSync`): every call through `run` is then checked.
      for (const m of bare.matchAll(new RegExp(String.raw`(?<![\w$.])(${ident})\s*=(?![=>])\s*(?:[^;\n=]*?(?:\|\||\?\?)\s*)?${escapeRe(d)}(?![\w$]|\s*[(.[])`, "g"))) {
        spans.push([m.index, m.index + m[0].length]);
        bind(m[1], spawner);
      }
    }
    for (const ns of [...namespaces]) {
      const NS = escapeRe(ns);
      for (const m of bare.matchAll(new RegExp(String.raw`(?<![\w$.])(${ident})\s*=\s*${NS}\s*\.\s*(${SPAWNERS.join("|")})(?![\w$]|\s*[(.[])`, "g"))) {
        spans.push([m.index, m.index + m[0].length]);
        bind(m[1], m[2]);
      }
      for (const m of bare.matchAll(new RegExp(String.raw`(?:const|let|var)\s*\{([^}]*)\}\s*=\s*${NS}(?![\w$]|\s*[(.[])`, "g"))) {
        spans.push([m.index, m.index + m[0].length]);
        for (const part of m[1].split(",")) {
          const [name, alias] = part.trim().split(/\s*:\s*/);
          if (SPAWNERS.includes(name)) bind((alias || name).trim(), name);
          else if (name === "default") add(namespaces, (alias || name).trim());
        }
      }
      for (const m of bare.matchAll(new RegExp(String.raw`(?<![\w$.])(${ident})\s*=\s*${NS}(?:\s*\.\s*default)?(?![\w$]|\s*[(.[])`, "g"))) {
        spans.push([m.index, m.index + m[0].length]);
        add(namespaces, m[1]);
      }
    }
  }
  const inSpan = (at) => spans.some(([s, e]) => at >= s && at < e);

  // ---- every call, and every use that is not a call ------------------------
  const calls = [...inlineCalls];
  for (const [d, spawner] of direct) {
    for (const m of bare.matchAll(new RegExp(String.raw`(?<![\w$.])${escapeRe(d)}(?![\w$])`, "g"))) {
      if (inSpan(m.index)) continue;
      const after = bare.slice(m.index + d.length).match(/^\s*\(/);
      if (after) { calls.push({ at: m.index, open: m.index + d.length + after[0].length - 1, spawner }); continue; }
      const rest = bare.slice(m.index + d.length);
      const lead = bare.slice(0, m.index);
      // Rebinding the name, or reading a property of it, hands the spawner to nothing.
      if (/^\s*=(?![=>])/.test(rest) || /(?:const|let|var)\s+$/.test(lead)) continue;
      if (/^\s*\.\s*(?!call\b|apply\b|bind\b)[A-Za-z_$]/.test(rest)) continue;
      report(m.index, "unfollowed", { name: d, why: `${d}, a child_process spawner, is used as a value` });
    }
  }
  for (const ns of namespaces) {
    for (const m of bare.matchAll(new RegExp(String.raw`(?<![\w$.])${escapeRe(ns)}(?![\w$])`, "g"))) {
      if (inSpan(m.index)) continue;
      const after = bare.slice(m.index + ns.length).match(new RegExp(String.raw`^\s*(?:\.\s*default\s*)?\.\s*(${SPAWNERS.join("|")})\s*\(`));
      if (after) calls.push({ at: m.index, open: m.index + ns.length + after[0].length - 1, spawner: after[1] });
      else report(m.index, "unfollowed", { name: ns, why: `${ns}, the child_process module, is used other than to call a spawner` });
    }
  }

  // ---- what each call runs -------------------------------------------------
  for (const call of calls) {
    const close = closeOf(bare, call.open);
    if (close < 0) { report(call.at, "unfollowed", { why: "a spawn call this scanner cannot delimit" }); continue; }
    const args = splitTop(bare, call.open + 1, close - 1).map((sp) => trimSpan(bare, sp)).filter(([s, e]) => e > s);
    if (!args.length) continue;
    const [p0, p1] = args[0];
    const programExpr = code.slice(p0, p1);
    const program = evaluate(code, bare, [p0, p1], 0);
    const options = args.slice(1).map(([s, e]) => resolveText(code, bare, [s, e]));
    const shellMode = (call.spawner && SHELL_ALWAYS.has(call.spawner))
      || options.some((t) => /\bshell\s*:\s*(?!false\b)[^,}\s]/.test(t) || /[{,]\s*shell\s*[,}]/.test(t));
    const values = program.values;
    if (shellMode) {
      if ([...values].some(shellRunsGit)) report(call.at, "git");
      else if (program.unknown) report(call.at, "unresolved", { expr: programExpr, why: "a shell command this scanner cannot evaluate" });
      continue;
    }
    if ([...values].some(isGitProgram)) { report(call.at, "git"); continue; }
    if ([...values].some((v) => SHELL.test(v.trim()) || WRAPPER.test(v.trim()))) {
      const shell = [...values].some((v) => SHELL.test(v.trim()));
      const elems = args.length > 1 ? arrayElements(code, bare, args[1]) : { values: new Set(), unknown: false };
      if (shell && [...elems.values].some(shellRunsGit)) { report(call.at, "git"); continue; }
      if (!shell && [...elems.values].some(isGitProgram)) { report(call.at, "git"); continue; }
      if (shell && elems.unknown) { report(call.at, "unresolved", { expr: programExpr, why: "a shell script this scanner cannot evaluate" }); continue; }
    }
    if (program.unknown) report(call.at, "unresolved", { expr: programExpr, why: "a program this scanner cannot evaluate" });
  }
  return findings;
}

/** The text of `span`, or of the object literal an identifier there is bound to. */
function resolveText(code, bare, [s, e]) {
  const text = code.slice(s, e);
  if (!/^[A-Za-z_$][\w$]*$/.test(text.trim())) return text;
  const m = bare.match(new RegExp(String.raw`(?:const|let|var)\s+${escapeRe(text.trim())}\s*=\s*\{`));
  if (!m) return text;
  const open = m.index + m[0].length - 1;
  const close = closeOf(bare, open);
  return close < 0 ? text : code.slice(open, close);
}

/** The values of an array literal's elements (or of the array an identifier is bound to). */
function arrayElements(code, bare, [s, e], depth = 0) {
  const out = { values: new Set(), unknown: false };
  if (bare[s] === "[") {
    const close = closeOf(bare, s);
    for (const sp of splitTop(bare, s + 1, close - 1)) {
      const [a, b] = trimSpan(bare, sp);
      if (b <= a) continue;
      if (bare.startsWith("...", a)) { out.unknown = true; continue; }
      const v = evaluate(code, bare, [a, b], depth + 1);
      for (const x of v.values) out.values.add(x);
      out.unknown ||= v.unknown;
    }
    return out;
  }
  const name = code.slice(s, e).trim();
  if (/^[A-Za-z_$][\w$]*$/.test(name) && depth < MAX_DEPTH) {
    let found = false;
    for (const m of bare.matchAll(new RegExp(String.raw`(?<![\w$.])${escapeRe(name)}\s*=(?![=>])\s*`, "g"))) {
      const at = m.index + m[0].length;
      if (bare[at] !== "[") { out.unknown = true; continue; }
      found = true;
      const inner = arrayElements(code, bare, [at, closeOf(bare, at)], depth + 1);
      for (const x of inner.values) out.values.add(x);
      out.unknown ||= inner.unknown;
    }
    if (!found) out.unknown = true;
    return out;
  }
  out.unknown = true;
  return out;
}

/** Every value the expression at `span` can take: {values: Set<string>, unknown: boolean}. */
function evaluate(code, bare, span, depth) {
  const none = () => ({ values: new Set(), unknown: true });
  if (depth > MAX_DEPTH) return none();
  let [s, e] = trimSpan(bare, span);
  if (e <= s) return none();
  // Outer parentheses.
  while (bare[s] === "(" && closeOf(bare, s) === e) [s, e] = trimSpan(bare, [s + 1, e - 1]);
  const union = (parts) => {
    const out = { values: new Set(), unknown: false };
    for (const p of parts) {
      const v = evaluate(code, bare, p, depth + 1);
      for (const x of v.values) if (out.values.size < MAX_VALUES) out.values.add(x);
      out.unknown ||= v.unknown;
    }
    return out;
  };
  // cond ? a : b
  const q = topLevelIndex(bare, s, e, (k) => bare[k] === "?" && bare[k + 1] !== "?" && bare[k + 1] !== "." && bare[k - 1] !== "?");
  if (q >= 0) {
    let nest = 0;
    for (let k = q + 1; k < e; k += 1) {
      if (!atTop(bare, q + 1, k)) continue;
      if (bare[k] === "?" && bare[k + 1] !== "?" && bare[k + 1] !== "." && bare[k - 1] !== "?") nest += 1;
      else if (bare[k] === ":") { if (nest === 0) return union([[q + 1, k], [k + 1, e]]); nest -= 1; }
    }
    return none();
  }
  for (const op of ["||", "??", "&&"]) {
    const parts = splitTop(bare, s, e, op);
    if (parts.length > 1) return union(parts);
  }
  const plus = splitTop(bare, s, e, "+").filter(([a, b]) => b > a);
  if (plus.length > 1) {
    let acc = [""];
    for (const p of plus) {
      const v = evaluate(code, bare, p, depth + 1);
      if (v.unknown || !v.values.size) return none();
      acc = acc.flatMap((x) => [...v.values].map((y) => x + y)).slice(0, MAX_VALUES);
    }
    return { values: new Set(acc), unknown: false };
  }
  const text = code.slice(s, e);
  // A string literal.
  if ((text[0] === "\"" || text[0] === "'") && text.at(-1) === text[0] && /^.\s*.$/s.test(bare.slice(s, e))) {
    return { values: new Set([unescape(text.slice(1, -1))]), unknown: false };
  }
  // A template literal.
  if (text[0] === "`" && closeTemplate(bare, s) === e) {
    let acc = [""];
    let k = s + 1;
    let quasi = "";
    while (k < e - 1) {
      if (bare[k] === "$" && bare[k + 1] === "{" && code[k] === "$") {
        const close = closeOf(bare, k + 1);
        const v = evaluate(code, bare, [k + 2, close - 1], depth + 1);
        if (v.unknown || !v.values.size) return none();
        acc = acc.flatMap((x) => [...v.values].map((y) => x + unescape(quasi) + y)).slice(0, MAX_VALUES);
        quasi = "";
        k = close;
        continue;
      }
      quasi += code[k];
      k += 1;
    }
    return { values: new Set(acc.map((x) => x + unescape(quasi))), unknown: false };
  }
  if (/^process\s*\.\s*execPath$/.test(text)) return { values: new Set(["node"]), unknown: false };
  // No program at all: spawn throws on these; none of them is git.
  if (/^(?:null|undefined|true|false|-?\d[\d_.]*)$/.test(text)) return { values: new Set(), unknown: false };
  // `which(name, …)`: the program `name` names, wherever PATH has it.
  const lookup = text.match(/^which\s*\(/);
  if (lookup && closeOf(bare, s + lookup[0].length - 1) === e) {
    const open = s + lookup[0].length - 1;
    const [first] = splitTop(bare, open + 1, e - 1);
    return evaluate(code, bare, first, depth + 1);
  }
  // An identifier.
  if (/^[A-Za-z_$][\w$]*$/.test(text)) return identifierValues(code, bare, text, depth);
  // A member of an object literal a binding holds: obj.key, obj["key"].
  const mem = text.match(/^([A-Za-z_$][\w$]*)\s*(?:\.\s*([A-Za-z_$][\w$]*)|\[\s*(["'])([^"']*)\3\s*\])$/);
  if (mem) return memberValues(code, bare, mem[1], mem[2] ?? mem[4], depth);
  return none();
}

function atTop(bare, from, at) {
  let depth = 0;
  for (let k = from; k < at; k += 1) {
    if (OPEN[bare[k]]) depth += 1;
    else if (bare[k] === ")" || bare[k] === "]" || bare[k] === "}") depth -= 1;
  }
  return depth === 0;
}

function topLevelIndex(bare, s, e, pred) {
  let depth = 0;
  for (let k = s; k < e; k += 1) {
    if (OPEN[bare[k]]) depth += 1;
    else if (bare[k] === ")" || bare[k] === "]" || bare[k] === "}") depth -= 1;
    else if (depth === 0 && pred(k)) return k;
  }
  return -1;
}

/** The offset just past the template literal opening at `s` (in `bare`). */
function closeTemplate(bare, s) {
  for (let k = s + 1; k < bare.length; k += 1) {
    if (bare[k] === "$" && bare[k + 1] === "{") { const c = closeOf(bare, k + 1); if (c < 0) return -1; k = c - 1; continue; }
    if (bare[k] === "`") return k + 1;
  }
  return -1;
}

/** The end of an assignment's right-hand side starting at `at`: a top-level `,` `;` closer, or a line end that does not continue. */
function rhsEnd(bare, at) {
  let depth = 0;
  for (let k = at; k < bare.length; k += 1) {
    const c = bare[k];
    if (OPEN[c]) depth += 1;
    else if (c === ")" || c === "]" || c === "}") { if (depth === 0) return k; depth -= 1; }
    else if (depth === 0 && (c === "," || c === ";")) return k;
    else if (depth === 0 && c === "\n") {
      const prev = bare.slice(at, k).trimEnd().slice(-1);
      const next = bare.slice(k + 1).trimStart()[0];
      if (!/[+\-*/%?:|&=,(]/.test(prev) && !/[+\-*/%?:|&.)]/.test(next || "")) return k;
    }
  }
  return bare.length;
}

/**
 * Every value an identifier is given by `=` anywhere in the file, and UNKNOWN
 * when it is (also) bound some way that carries no value here: a parameter,
 * an import, a destructure, a loop or catch binding.
 */
function identifierValues(code, bare, name, depth) {
  const N = escapeRe(name);
  const out = { values: new Set(), unknown: false };
  let assigned = false;
  for (const m of bare.matchAll(new RegExp(String.raw`(?<![\w$.])${N}\s*=(?![=>])`, "g"))) {
    // Not the key of an object literal `{ a = 1 }` shorthand default — that is a binding with a default, counted the same.
    const at = m.index + m[0].length;
    const v = evaluate(code, bare, [at, rhsEnd(bare, at)], depth + 1);
    for (const x of v.values) out.values.add(x);
    out.unknown ||= v.unknown;
    assigned = true;
  }
  const W = String.raw`(?<![\w$.])${N}(?![\w$])`;
  const unvalued = [
    new RegExp(String.raw`function\s*\*?\s*[\w$]*\s*\(([^)]*)\)`, "g"),
    /\(([^()]*)\)\s*=>/g,
    new RegExp(String.raw`(?<![\w$.])${N}\s*=>`, "g"),
    /(?:const|let|var)\s*([{[][^=]*[}\]])\s*=/g,
    /import\s+([^;]*?)\s+from\b/g,
    new RegExp(String.raw`for\s*\(\s*(?:const|let|var)\s+${N}\s+(?:of|in)\b`, "g"),
    new RegExp(String.raw`catch\s*\(\s*${N}\s*\)`, "g"),
    new RegExp(String.raw`(?:const|let|var)\s+${N}\s*[;\n]`, "g"),
  ];
  for (const re of unvalued) {
    for (const m of bare.matchAll(re)) {
      const inner = m[1] === undefined ? m[0] : m[1];
      // A name with a default inside a parameter list or destructure was counted above.
      if (new RegExp(W).test(inner) && !new RegExp(String.raw`${W}\s*=(?![=>])`).test(inner)) out.unknown = true;
    }
  }
  if (!assigned) out.unknown = true;
  return out;
}

function memberValues(code, bare, obj, key, depth) {
  const none = { values: new Set(), unknown: true };
  const m = bare.match(new RegExp(String.raw`(?:const|let|var)\s+${escapeRe(obj)}\s*=\s*(?:Object\s*\.\s*freeze\s*\(\s*)?\{`));
  if (!m) return none;
  const open = m.index + m[0].length - 1;
  const close = closeOf(bare, open);
  if (close < 0) return none;
  for (const sp of splitTop(bare, open + 1, close - 1)) {
    const [a, b] = trimSpan(bare, sp);
    const colon = topLevelIndex(bare, a, b, (k) => bare[k] === ":");
    const keyText = code.slice(a, colon < 0 ? b : colon).trim().replace(/^["'`]|["'`]$/g, "");
    if (keyText !== key) continue;
    return colon < 0 ? identifierValues(code, bare, key, depth + 1) : evaluate(code, bare, [colon + 1, b], depth + 1);
  }
  return none;
}
