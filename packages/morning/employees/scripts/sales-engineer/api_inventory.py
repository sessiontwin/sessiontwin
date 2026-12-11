#!/usr/bin/env python3
"""api_inventory.py - what the product exposes at HEAD, from code, not from docs.

Ships with the workforce plugin (scripts/sales-engineer/). The sales-engineer
employee runs it and never edits it; its sha256 is pinned in
agents/sales-engineer.md.

Prints, with repo-relative path:line citations:
  ROUTE <METHOD> <full path> -> <file:line> [mount <file:line> ...]
  FIELD <Model>.<field> <Type> -> <file:line>
  FLAG UNMOUNTED|UNRESOLVED ...   (a route whose prefix could not be proved)
  ROUTES=<n> MODELS=<n> FIELDS=<n> UNMOUNTED=<n> UNRESOLVED=<n>

Understands: Express routers mounted with app.use('/prefix', router) across
files (import / require / named exports), .route('/x').get().post() chains,
Next.js app-router route handlers (exported GET/POST/...), pages/api files,
and Prisma models.

Exit codes: 0 = inventory built; 1 = zero routes or zero models parsed (an
empty inventory is a failure, not a quiet repo); 2 = usage error.
  --find METHOD PATH   exit 0 if a route matches (":id" and "[id]" match any
                       segment), 1 if none, 3 if the inventory itself failed.
  --self-test          runs planted fixtures; exit 0 only if every case behaves.
"""
import os
import re
import sys
import tempfile

SKIP_DIRS = {"node_modules", ".git", "dist", "build", ".next", "coverage", "vendor"}
CODE_EXT = (".ts", ".tsx", ".js", ".mjs", ".cjs", ".jsx")
METHODS = ("get", "post", "put", "patch", "delete", "all")
Q = r"""['"`]"""

RE_ROUTE = re.compile(r"\b([A-Za-z_$][\w$]*)\s*\.\s*(" + "|".join(METHODS) + r")\s*\(\s*" + Q + r"([^'\"`]*)" + Q)
RE_CHAIN_START = re.compile(r"\b([A-Za-z_$][\w$]*)\s*\.\s*route\s*\(\s*" + Q + r"([^'\"`]*)" + Q + r"\s*\)")
RE_CHAIN_METHOD = re.compile(r"\.\s*(" + "|".join(METHODS) + r")\s*\(")
RE_USE = re.compile(r"\b([A-Za-z_$][\w$]*)\s*\.\s*use\s*\(\s*" + Q + r"([^'\"`]*)" + Q + r"\s*,(.*)")
RE_APP = re.compile(r"\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*express\s*\(\s*\)")
RE_ROUTER = re.compile(r"\b(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:express\s*\.\s*)?Router\s*\(")
RE_IMPORT_DEFAULT = re.compile(r"^\s*import\s+([A-Za-z_$][\w$]*)\s*(?:,\s*\{[^}]*\})?\s*from\s*['\"]([^'\"]+)['\"]")
RE_IMPORT_NAMED = re.compile(r"^\s*import\s+(?:[A-Za-z_$][\w$]*\s*,\s*)?\{([^}]*)\}\s*from\s*['\"]([^'\"]+)['\"]")
RE_REQUIRE = re.compile(r"\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*require\s*\(\s*['\"]([^'\"]+)['\"]\s*\)")
RE_REQUIRE_NAMED = re.compile(r"\b(?:const|let|var)\s+\{([^}]*)\}\s*=\s*require\s*\(\s*['\"]([^'\"]+)['\"]\s*\)")
RE_INLINE_REQUIRE = re.compile(r"require\s*\(\s*['\"]([^'\"]+)['\"]\s*\)")
RE_EXPORT_DEFAULT = re.compile(r"(?:export\s+default|module\.exports\s*=)\s*([A-Za-z_$][\w$]*)\s*;?\s*$")
RE_NEXT_EXPORT = re.compile(r"export\s+(?:async\s+)?(?:function|const|let)\s+(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\b")
RE_NEXT_REEXPORT = re.compile(r"export\s*\{([^}]*)\}")
RE_MODEL = re.compile(r"^\s*model\s+(\w+)\s*\{")
RE_FIELD = re.compile(r"^\s*(\w+)\s+([A-Za-z]\w*(?:\[\])?\??)")


def walk(root, base):
    start = os.path.join(root, base) if base else root
    if not os.path.isdir(start):
        return
    for d, dirs, files in os.walk(start):
        dirs[:] = sorted(x for x in dirs if x not in SKIP_DIRS)
        for f in sorted(files):
            yield os.path.join(d, f)


def rel(root, p):
    return os.path.relpath(p, root).replace(os.sep, "/")


def read_lines(p):
    try:
        with open(p, encoding="utf-8", errors="replace") as fh:
            return fh.read().split("\n")
    except OSError:
        return []


def resolve_module(from_file, spec):
    if not spec.startswith("."):
        return None
    base = os.path.normpath(os.path.join(os.path.dirname(from_file), spec))
    cands = [base] + [base + e for e in CODE_EXT] + [os.path.join(base, "index" + e) for e in CODE_EXT]
    for c in cands:
        if os.path.isfile(c):
            return c
    if base.endswith(".js"):  # TS projects import './x.js' that is x.ts on disk
        for e in (".ts", ".tsx"):
            if os.path.isfile(base[:-3] + e):
                return base[:-3] + e
    return None


def express_inventory(root, api_dirs):
    files = [p for d in api_dirs for p in walk(root, d) if p.endswith(CODE_EXT) and not re.search(r"\.(test|spec)\.", p)]
    routes = []      # (file, owner_var, method, path, line)
    mounts = []      # (file, owner_var, prefix, target_key or None, line)
    apps = set()     # (file, var)
    defaults = {}    # file -> var
    bindings = {}    # (file, local) -> (file2, var2 or "default")
    for f in files:
        lines = read_lines(f)
        for i, ln in enumerate(lines, 1):
            m = RE_APP.search(ln)
            if m:
                apps.add((f, m.group(1)))
            m = RE_EXPORT_DEFAULT.search(ln)
            if m:
                defaults[f] = m.group(1)
            m = RE_IMPORT_DEFAULT.search(ln)
            if m:
                tgt = resolve_module(f, m.group(2))
                if tgt:
                    bindings[(f, m.group(1))] = (tgt, "default")
            for rx in (RE_IMPORT_NAMED, RE_REQUIRE_NAMED):
                m = rx.search(ln)
                if m:
                    tgt = resolve_module(f, m.group(2))
                    if tgt:
                        for part in m.group(1).split(","):
                            part = part.strip()
                            if not part:
                                continue
                            bits = re.split(r"\s+as\s+|\s*:\s*", part)
                            orig, local = bits[0].strip(), bits[-1].strip()
                            bindings[(f, local)] = (tgt, orig)
            m = RE_REQUIRE.search(ln)
            if m:
                tgt = resolve_module(f, m.group(2))
                if tgt:
                    bindings[(f, m.group(1))] = (tgt, "default")
            for m in RE_ROUTE.finditer(ln):
                routes.append((f, m.group(1), m.group(2).upper(), m.group(3), i))
            m = RE_CHAIN_START.search(ln)
            if m:
                owner, path = m.group(1), m.group(2)
                j = i
                seg = ln[m.end():]
                while True:
                    for mm in RE_CHAIN_METHOD.finditer(seg):
                        routes.append((f, owner, mm.group(1).upper(), path, j))
                    if ";" in seg or j >= len(lines) or j - i > 40:
                        break
                    nxt = lines[j]
                    if not nxt.strip().startswith("."):
                        break
                    j += 1
                    seg = nxt
            m = RE_USE.search(ln)
            if m:
                owner, prefix, rest = m.group(1), m.group(2), m.group(3)
                inline = RE_INLINE_REQUIRE.search(rest)
                if inline:
                    tgt = resolve_module(f, inline.group(1))
                    mounts.append((f, owner, prefix, (tgt, "default") if tgt else None, i))
                else:
                    idents = re.findall(r"[A-Za-z_$][\w$.]*", rest.split(")")[0] if rest.count("(") == 0 else rest)
                    last = idents[-1] if idents else None
                    mounts.append((f, owner, prefix, ("__local__", last) if last else None, i))

    def canon(f, var):
        seen = set()
        while (f, var) in bindings and (f, var) not in seen:
            seen.add((f, var))
            f, var = bindings[(f, var)]
        if var == "default":
            var = defaults.get(f, "default")
        return (f, var)

    parent = {}  # child router key -> list of (owner key, prefix, file, line)
    for (f, owner, prefix, tgt, line) in mounts:
        if tgt is None:
            continue
        if tgt[0] == "__local__":
            child = canon(f, tgt[1].split(".")[-1])
        else:
            child = canon(tgt[0], tgt[1])
        parent.setdefault(child, []).append((canon(f, owner), prefix, f, line))

    def prefixes(key, depth=0):
        if key in apps:
            return [("", [])]
        if depth > 12 or key not in parent:
            return None
        out = []
        for (owner, prefix, f, line) in parent[key]:
            ups = prefixes(owner, depth + 1)
            if ups is None:
                continue
            for (p, via) in ups:
                out.append((p + prefix, via + ["%s:%d" % (rel(root, f), line)]))
        return out or None

    result, flags = [], []
    for (f, owner, method, path, line) in routes:
        cite = "%s:%d" % (rel(root, f), line)
        if "${" in path:
            flags.append("FLAG UNRESOLVED %s %s -> %s (template path)" % (method, path, cite))
            continue
        ups = prefixes(canon(f, owner))
        if ups is None:
            flags.append("FLAG UNMOUNTED %s %s -> %s (no mount chain to an express() app found)" % (method, path, cite))
            continue
        for (p, via) in ups:
            full = re.sub(r"/+", "/", (p + "/" + path) if path and not path.startswith("/") else p + path) or "/"
            if len(full) > 1:
                full = full.rstrip("/")
            result.append((method, full, cite, via))
    return result, flags


def next_inventory(root, web_dirs):
    out = []
    for d in web_dirs:
        for p in walk(root, d):
            r = rel(root, p)
            parts = r.split("/")
            name = parts[-1]
            if re.match(r"route\.(ts|js|tsx|jsx|mjs)$", name) and "app" in parts:
                segs = parts[parts.index("app") + 1:-1]
                segs = [s for s in segs if not (s.startswith("(") and s.endswith(")")) and not s.startswith("@")]
                segs = [":" + s.strip("[]").lstrip(".") if s.startswith("[") else s for s in segs]
                url = "/" + "/".join(segs)
                for i, ln in enumerate(read_lines(p), 1):
                    for m in RE_NEXT_EXPORT.finditer(ln):
                        out.append((m.group(1), url, "%s:%d" % (r, i), []))
                    m = RE_NEXT_REEXPORT.search(ln)
                    if m:
                        for part in m.group(1).split(","):
                            nm = part.split(" as ")[-1].strip()
                            if nm in ("GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"):
                                out.append((nm, url, "%s:%d" % (r, i), []))
            elif "pages" in parts and "api" in parts and name.endswith(CODE_EXT) and parts.index("api") == parts.index("pages") + 1:
                segs = parts[parts.index("pages") + 1:]
                segs[-1] = re.sub(r"\.(ts|tsx|js|jsx|mjs)$", "", segs[-1])
                if segs[-1] == "index":
                    segs = segs[:-1]
                segs = [":" + s.strip("[]").lstrip(".") if s.startswith("[") else s for s in segs]
                out.append(("ANY", "/" + "/".join(segs), "%s:1" % r, []))
    return out


def prisma_inventory(root):
    fields, models = [], 0
    for p in walk(root, ""):
        if not p.endswith(".prisma"):
            continue
        cur = None
        for i, ln in enumerate(read_lines(p), 1):
            m = RE_MODEL.match(ln)
            if m:
                cur, models = m.group(1), models + 1
                continue
            if cur and ln.strip().startswith("}"):
                cur = None
                continue
            if cur:
                s = ln.strip()
                if not s or s.startswith("//") or s.startswith("@@"):
                    continue
                m = RE_FIELD.match(ln)
                if m:
                    fields.append("FIELD %s.%s %s -> %s:%d" % (cur, m.group(1), m.group(2), rel(root, p), i))
    return models, fields


def build(root, api_dirs, web_dirs):
    express, flags = express_inventory(root, api_dirs)
    nxt = next_inventory(root, web_dirs)
    models, fields = prisma_inventory(root)
    routes = sorted(set((m, u, c, " ".join("mount " + v for v in via)) for (m, u, c, via) in express + nxt), key=lambda t: (t[1], t[0], t[2]))
    return routes, flags, models, fields


def path_matches(pattern, actual):
    a = [s for s in pattern.strip("/").split("/")]
    b = [s for s in actual.strip("/").split("/")]
    if len(a) != len(b):
        return False
    for x, y in zip(a, b):
        if x == y or x.startswith(":") or y.startswith(":") or (x.startswith("[") and x.endswith("]")):
            continue
        return False
    return True


def main(argv):
    args = list(argv)
    if "--self-test" in args:
        return self_test()
    root = "."
    api_dirs, web_dirs = ["apps/api"], ["apps/web"]
    find = None
    while args:
        a = args.pop(0)
        if a == "--root" and args:
            root = args.pop(0)
        elif a == "--api" and args:
            api_dirs = args.pop(0).split(",")
        elif a == "--web" and args:
            web_dirs = args.pop(0).split(",")
        elif a == "--find" and len(args) >= 2:
            find = (args.pop(0).upper(), args.pop(0))
        else:
            sys.stderr.write(__doc__)
            return 2
    root = os.path.abspath(root)
    routes, flags, models, fields = build(root, api_dirs, web_dirs)
    if find:
        if not routes or not models:
            print("INVENTORY_FAILED ROUTES=%d MODELS=%d" % (len(routes), models))
            return 3
        hits = [r for r in routes if (r[0] == find[0] or r[0] in ("ALL", "ANY")) and path_matches(find[1], r[1])]
        for (m, u, c, via) in hits:
            print(("FOUND %s %s -> %s %s" % (m, u, c, via)).rstrip())
        if not hits:
            print("NOT_FOUND %s %s (searched %d routes)" % (find[0], find[1], len(routes)))
        return 0 if hits else 1
    for (m, u, c, via) in routes:
        print(("ROUTE %s %s -> %s %s" % (m, u, c, via)).rstrip())
    for f in fields:
        print(f)
    for f in flags:
        print(f)
    unm = sum(1 for f in flags if "UNMOUNTED" in f)
    print("ROUTES=%d MODELS=%d FIELDS=%d UNMOUNTED=%d UNRESOLVED=%d" % (len(routes), models, len(fields), unm, len(flags) - unm))
    return 0 if routes and models else 1


FIXTURE = {
    "apps/api/src/app.ts": "import express from 'express';\nimport invoices from './routes/invoices';\nimport { customersRouter } from './routes/customers';\nconst app = express();\napp.use('/v1/invoices', requireAuth, invoices);\napp.use('/v1', customersRouter);\nexport default app;\n",
    "apps/api/src/routes/invoices.ts": "import { Router } from 'express';\nconst r = Router();\nr.get('/', list);\nr.post('/bulk', bulk);\nr.route('/:id')\n  .get(one)\n  .patch(update);\nexport default r;\n",
    "apps/api/src/routes/customers.ts": "import { Router } from 'express';\nexport const customersRouter = Router();\ncustomersRouter.get('/customers/:id', one);\n",
    "apps/api/src/routes/orphan.ts": "import { Router } from 'express';\nconst o = Router();\no.post('/payments', pay);\nexport default o;\n",
    "apps/web/app/api/(public)/reports/[id]/route.ts": "export async function GET(req) { return null }\n",
    "prisma/schema.prisma": "model Invoice {\n  id     String @id\n  amount Decimal\n  @@index([id])\n}\n",
}


def self_test():
    cases = []
    with tempfile.TemporaryDirectory() as t:
        for p, body in FIXTURE.items():
            fp = os.path.join(t, p)
            os.makedirs(os.path.dirname(fp), exist_ok=True)
            with open(fp, "w") as fh:
                fh.write(body)
        routes, flags, models, fields = build(t, ["apps/api"], ["apps/web"])
        have = {(m, u) for (m, u, c, v) in routes}
        cases.append(("mounted router resolves POST /v1/invoices/bulk", ("POST", "/v1/invoices/bulk") in have))
        cases.append(("route() chain resolves PATCH /v1/invoices/:id", ("PATCH", "/v1/invoices/:id") in have))
        cases.append(("named export router resolves GET /v1/customers/:id", ("GET", "/v1/customers/:id") in have))
        cases.append(("Next.js route handler GET /api/reports/:id", ("GET", "/api/reports/:id") in have))
        cases.append(("unmounted router is flagged, not invented", any("UNMOUNTED POST /payments" in f for f in flags) and not any(u == "/payments" for (m, u) in have)))
        cases.append(("prisma field cited", any(f.startswith("FIELD Invoice.amount Decimal -> prisma/schema.prisma:3") for f in fields) and models == 1))
        cases.append(("--find refuses a route that does not exist", main(["--root", t, "--find", "POST", "/v1/payments"]) == 1))
        cases.append(("--find accepts a parameterised match", main(["--root", t, "--find", "GET", "/v1/invoices/812"]) == 0))
        empty = os.path.join(t, "empty")
        os.makedirs(empty)
        cases.append(("zero routes and models is exit 1, not a pass", main(["--root", empty]) == 1))
        cases.append(("--find on an empty inventory is exit 3", main(["--root", empty, "--find", "GET", "/x"]) == 3))
    bad = [n for (n, ok) in cases if not ok]
    for (n, ok) in cases:
        print("%s %s" % ("ok  " if ok else "FAIL", n))
    print("SELF_TEST_CASES=%d FAILED=%d" % (len(cases), len(bad)))
    return 0 if cases and not bad else 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
