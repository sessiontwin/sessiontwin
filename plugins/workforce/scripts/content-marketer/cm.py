#!/usr/bin/env python3
"""cm.py - the content-marketer's checks. Ships in scripts/content-marketer/; run from the repo root.

  check F [--record R] [--ids FILE] [--account NAME] [--subject 60 --preheader 90]
        F is the reader-facing artifact: everything above its `## Notes for` heading is the publication
        text (a `Sources:` line is skipped). R is the working record (default: F with .md -> .record.md)
        holding the brief (`target length: <n> words`), `### Quote register` and `### Evidence Ledger`.
  pillars CSV | audit CSV | kanon company/crm/accounts.csv COL=VALUE|COL=LO-HI ... [--k 5]
  account NAME [EMAIL DOMAIN PERSON ...] | selftest (run at install, not per task)
exit 0 pass; 1 refused (BAD lines name why); 2 account: a source was missing; 3 the check did not run
"""
import csv, datetime, os, re, subprocess, sys, tempfile
A, bad = sys.argv, []
NUMW = r"\b(half|halves|halved|quarters?|thirds?|twice|doubled|tripled|dozens?|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fifteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundreds?|thousands?|millions?|billions?)\b"
MON = r"(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?"
DATE = r"\b\d{4}-\d\d-\d\d\b|\b(19|20)\d\d\b|\b" + MON + r" \d{1,2}\b|\b\d{1,2} " + MON + r"|(?m:^\s*\d+[.)]\s)"
HYP = r"\b(say|suppose|imagine|for example|for instance|if you|hypothetical)\b"
STOPW = r"dispute|legal hold|litigation|escalat|unpaid|overdue|collections|negotiation hold|do not contact|opt.?out|publicity|not be named"
SEV1 = r"\b(sev(erity)?[ _-]?1|p1|critical)\b"
def opt(k, d=None): return A[A.index(k) + 1] if k in A else d
def rd(p): return open(p, encoding="utf-8", errors="replace").read() if p and os.path.isfile(p) else None
def norm(s): return re.sub(r"\s+", " ", s.translate(str.maketrans("‘’“”", "''\"\"")).replace("…", "...")).strip().lower()
def nums(s): s = re.sub(DATE, " ", s, flags=re.I); return {n.replace(",", "").rstrip(".") for n in re.findall(r"\d+/\d+|[½¼¾⅓⅔]|\d[\d,.]*%?", s)} | {w.lower() for w in re.findall(NUMW, s, re.I)}
def rows_of(p):
    r = list(csv.DictReader(open(p, encoding="utf-8"))) if rd(p) is not None else sys.exit(f"MISSING {p}")
    return r or sys.exit(f"NO_ROWS {p}")
def table(t, head):  # (heading found?, data rows) of the first markdown table under a heading containing `head`
    m = re.search(r"^#+ [^\n]*" + head + r"[^\n]*\n(.*?)(?=^#|\Z)", t, re.S | re.M | re.I)
    rows = [[c.strip(" `") for c in l.strip().strip("|").split("|")] for l in (m.group(1) if m else "").splitlines() if l.strip().startswith("|")]
    return m is not None, [r + [""] * 4 for r in rows[1:] if not set("".join(r)) <= set("-: ")]
def found(q, src):  # None when every fragment between ellipses and [brackets] is in the source, in order, the first starting on the cited line
    path, _, line = src.strip(" `").rpartition(":") if re.search(r":\d+$", src.strip(" `")) else (src.strip(" `"), "", "")
    if rd(path) is None: return f"SOURCE_MISSING {path}"
    L = rd(path).splitlines(); text, pos = norm(" ".join(L)), 0
    frags = [f for f in (x.strip(" .,;:!?'\"") for x in re.split(r"\.\.\.|\[[^\]]*\]", norm(q).strip("\"'"))) if f] or [""]
    for f in frags:
        i = text.find(f, pos) if f else -1
        if i < 0: return f"NOT_VERBATIM '{f[:50]}'" + (" (out of order)" if f and f in text else "")
        pos = i + len(f)
    n = int(line or 0)
    if n and not 0 <= norm(" ".join(L[n - 1:n + 20])).find(frags[0]) <= len(norm(" ".join(L[n - 1:n]))): return f"WRONG_LINE {src.strip()}"
def check(f):
    t = rd(f) or sys.exit(f"MISSING {f}")
    r = opt("--record", re.sub(r"\.md$", "", f) + ".record.md")
    notes = rd(r)
    if notes is None: print(f"CRASH no working record {r} (the check did not run: not a pass)"); sys.exit(3)
    pub = re.split(r"(?m)^## Notes for\b", t)[0]
    pub = "\n".join(l for l in pub.splitlines() if not re.match(r"\s*\**Sources:", l))
    if not pub.strip(): sys.exit("EMPTY_PUBLICATION_TEXT")
    if re.search(r"\[(TK|TBD|INSERT|TODO)\]|lorem ipsum|\bTBD\b", pub, re.I): bad.append("PLACEHOLDER")
    if re.search(r"\[confirm:|<!--|\[[A-Z][A-Z0-9_@-]{2,}\]", pub): bad.append("RECORD_MARKUP_IN_PUBLICATION_TEXT (confirm notes, tags or comments belong in NOTES or the record)")
    if "ILLUSTRATIVE" in pub: bad.append("ILLUSTRATIVE_IN_PUBLICATION_TEXT")
    has, ledger = table(notes, "Evidence Ledger"); cls = {}
    if not has: bad.append("NO_EVIDENCE_LEDGER")
    for r in ledger:  # only the Claim column counts: row numbers and sources never vouch for a numeral
        for n in nums(r[1]): cls.setdefault(n, set()).update(re.findall(r"VERIFIED|SOURCED|ATTESTED|ESTIMATE|ASSUMPTION|OPINION", r[2].upper()))
    for para in re.split(r"\n\s*\n", pub):
        for n in sorted(nums(para)):
            c = cls.get(n)
            if c is None: bad.append(f"NOT_IN_LEDGER_CLAIM {n}")
            elif not c: bad.append(f"UNCLASSIFIED {n}")
            elif not c & {"VERIFIED", "SOURCED", "ATTESTED", "OPINION"} and not re.search(HYP, para, re.I): bad.append(f"UNMARKED_HYPOTHETICAL {n}")
    reg = {norm(r[0]).strip("\"' .,"): r[1] for r in table(notes, "Quote register")[1]}
    pubq = [norm(q).strip(" .,") for q in re.findall(r"[\"“]([^\"”\n]{12,})[\"”]", pub) if len(q.split()) >= 3]
    bad.extend(f"QUOTE_NOT_IN_REGISTER '{q[:50]}'" for q in pubq if q not in reg)
    bad.extend(f"QUOTE {w}" for w in (found(q, s) for q, s in reg.items()) if w)
    body = re.split(r"(?m)^### Plain-text version", pub)[0]; words = re.findall(r"[A-Za-z0-9$£€][\w'’.,%$-]*", body)
    m = re.search(r"target length\D{0,30}?(\d[\d,]*)", notes, re.I); target = int(m.group(1).replace(",", "")) if m else 0
    print(f"WORDS={len(words)} TARGET={target or 'NONE'} QUOTES={len(pubq)} REGISTER={len(reg)}")
    if abs(len(words) - target) > 0.1 * target or not target: bad.append(f"LENGTH {len(words)} not within 10% of target {target or 'NONE (the brief states no target length)'}")
    first = " ".join(re.sub(r"(?m)^#+ .*$", "", body).split()[:100]); print("FIRST100:", first)
    bad.extend(f"THROAT_CLEARING '{w}'" for w in re.findall(r"in today's|in this (?:article|post|guide)|we'll explore|welcome to|have you ever wondered|more important than ever", first, re.I))
    for sec, lim in (("Subject", int(opt("--subject", 60))), ("Preheader", int(opt("--preheader", 90)))):
        s = re.search(r"^### " + sec + r"[^\n]*\n(.*?)(?=^#|\Z)", pub, re.S | re.M)
        for o in [re.sub(r"^\s*([-*]|\d+[.)])\s*", "", l).strip().strip("\"“”") for l in (s.group(1) if s else "").splitlines() if l.strip()] or ([""] if s else []):
            print(f"{sec.upper()}_LEN={len(o)}/{lim} {o}")
            if not o or len(o) > lim: bad.append(f"{sec.upper()}_LENGTH {len(o)} (limit {lim})")
    gp = next((p for p in ("company/glossary.md", "glossary.md", "docs/glossary.md") if os.path.isfile(p)), None); g = rd(gp)
    terms = {x.strip(" *`") for grp in re.findall(r"\*\*([^*\n]{2,40})\*\*|^\|\s*([^|\n]{2,40}?)\s*\||^[-*] ([^:\n]{2,40}):", g or "", re.M) for x in grp if x.strip(" *`").lower() not in ("", "term", "word")}
    nouns = sorted(x for x in terms if re.search(r"(?<!\w)" + re.escape(x) + r"(?!\w)", pub, re.I))
    exists = lambda cell: any(os.path.isfile(re.sub(r"[:#][\w.,-]*$", "", x)) for x in re.findall(r"[\w./-]+\.\w+(?:[:#][\w.,-]+)?", cell))
    data = sum(1 for r in ledger if re.search(r"VERIFIED|ATTESTED", r[2], re.I) and exists(r[3]))  # any repo file, not only company/
    print(f"PRODUCT_NOUNS={len(nouns) if g is not None else 'UNKNOWN (no glossary file)'} {nouns[:8]} CUSTOMER_QUOTES={len(pubq)} COMPANY_DATA_ROWS={data}")
    if "### Subject" not in pub and len(pubq) + data == 0: bad.append("GENERIC: no customer quote and no company-data row backs the publication text")
    ids = {l.strip() for l in (rd(opt("--ids")) or "").splitlines() if len(l.strip()) > 1}
    if opt("--ids") and not ids: bad.append("NO_IDENTIFIERS (an empty list makes this check vacuous)")
    if opt("--account"):  # floor: every value in the customer's CRM row that at most 2 accounts share, and its email domains
        rows = rows_of("company/crm/accounts.csv"); mine = [r for r in rows if opt("--account").lower() in " ".join(map(str, r.values())).lower()]
        if not mine: bad.append("NO_CRM_ROW for --account")
        for r in mine:
            ids |= {v.strip() for k, v in r.items() if v and (len(v.strip()) > 2 or v.strip().isdigit() and len(v.strip()) > 1) and sum((x.get(k) or "") == v for x in rows) <= 2}
            ids |= set(re.findall(r"@([\w.-]+\.\w+)", " ".join(map(str, r.values()))))
    bad.extend(f"IDENTIFIER_IN_PUBLICATION_TEXT {i}" for i in sorted(ids) if re.search(r"(?<!\w)" + re.escape(i) + r"(?!\w)", pub, re.I))
    if ids: print(f"IDENTIFIERS_CHECKED={len(ids)}")
def pillars(f):  # an interview .md counts once per pillar; a csv/json row counts per line
    rows, src = rows_of(f), {}
    if {"pillar", "quote", "source_path_line"} - set(rows[0]): sys.exit("MISSING_COLUMNS")
    for i, r in enumerate(rows, 2):
        w, p = found(r["quote"], r["source_path_line"]), r["source_path_line"].strip(" `")
        if w: bad.append(f"ROW {i} {w}")
        else: src.setdefault(r["pillar"], set()).add(p.rpartition(":")[0] if ".md:" in p else p)
    for p in sorted({r["pillar"] for r in rows}):
        print(f"PILLAR {p} SOURCES={len(src.get(p, ()))}")
        if len(src.get(p, ())) < 3: bad.append(f"PILLAR_UNDER_3_SOURCES {p}")
def audit(f):
    rows = rows_of(f); need = {"url", "pillar", "intent", "last_updated", "sessions_prev", "sessions_curr", "conversions", "data_source", "verdict", "reason"}
    if need - set(rows[0]): sys.exit(f"MISSING_COLUMNS {sorted(need - set(rows[0]))}")
    for r in rows:
        u, v, ds, why = r["url"], r["verdict"].strip().lower(), r["data_source"].strip(), r["reason"].strip()
        try: a, b = float(r["sessions_prev"]), float(r["sessions_curr"])
        except ValueError: a = b = None
        if v not in ("keep", "refresh", "merge", "prune"): bad.append(f"{u} BAD_VERDICT '{v}'")
        if a is not None and not os.path.isfile(ds.split()[0] if ds else "-"): bad.append(f"{u} NUMBERS_WITHOUT_A_SOURCE_FILE '{ds}'")
        trend = (b - a) / a * 100 if a else None
        try: age = (datetime.date.today() - datetime.date.fromisoformat(r["last_updated"].strip())).days
        except ValueError: age = 0; bad.append(f"{u} BAD_DATE '{r['last_updated']}'")
        if v in ("merge", "prune") and trend is None: bad.append(f"{u} {v.upper()}_WITHOUT_MEASURED_TRAFFIC")
        if v == "keep" and not why and (age > 365 or (trend or 0) <= -20): bad.append(f"{u} DECAYING_OR_OLD_KEEP_WITHOUT_REASON")
        print(f"{u} TREND={'NOT MEASURED' if trend is None else f'{trend:+.0f}%'} AGE_DAYS={age} CONVERSIONS={r['conversions'] or 'NOT MEASURED'} VERDICT={v}")
def kanon(f):
    rows, k, conds = rows_of(f), int(opt("--k", 5)), [c.split("=", 1) for c in A[3:] if "=" in c and not c.startswith("--")]
    if not conds or any(c not in rows[0] for c, _ in conds): sys.exit("NO_DESCRIPTORS_OR_NO_SUCH_COLUMN")
    def ok(r, c, v):
        m = re.fullmatch(r"([\d.]+)-([\d.]+)", v)
        try: return float(m[1]) <= float(r[c]) <= float(m[2]) if m else r[c].strip().lower() == v.lower()
        except ValueError: return False
    n = sum(all(ok(r, c, v) for c, v in conds) for r in rows); print(f"K={n} THRESHOLD={k}")
    if n < k: bad.append(f"K_BELOW_THRESHOLD {n}<{k}: these descriptors single the customer out" if n else "DESCRIPTOR_MATCHES_NOTHING (the customer's own row must match)")
def account(T):
    T, stops, notrun = [x.lower() for x in T if x.strip()], [], []
    d = rd("company/dnc.csv")
    if d is None: notrun.append("company/dnc.csv")
    stops += [f"DNC {l.strip()}" for l in (d or "").splitlines()[1:] if any(x in l.lower() for x in T)]
    for p, pat in (("company/crm/accounts.csv", STOPW), ("company/support/tickets.csv", SEV1)):
        if rd(p) is None: notrun.append(p); continue
        hits = [" ".join(map(str, r.values())) for r in csv.DictReader(open(p, encoding="utf-8")) if T[0] in " ".join(map(str, r.values())).lower()]
        if p.endswith("accounts.csv"): print("CRM", hits); stops += [] if hits else ["NO_CRM_ROW: owner, status and health cannot be checked"]
        stops += [f"{p} {s[:100]}" for s in hits if re.search(pat, s, re.I) and not re.search(r"\b(closed|resolved|solved)\b", s, re.I)]
    for root, pat in (("company/contracts", STOPW), ("company/notes", STOPW), ("logs", SEV1)):
        if not os.path.isdir(root): notrun.append(root); continue
        for dp, _, fs in os.walk(root):
            for fn in fs:  # the whole file when its name carries the account; otherwise 5 lines either side of each mention
                L = (rd(os.path.join(dp, fn)) or "").splitlines()
                near = range(len(L)) if any(re.sub(r"\W+", "", x) in re.sub(r"\W+", "", fn.lower()) for x in T) else {j for i, l in enumerate(L) if any(x in l.lower() for x in T) for j in range(i - 5, i + 6)}
                stops += [f"{dp}/{fn}:{i + 1} {L[i].strip()[:90]}" for i in sorted(near) if 0 <= i < len(L) and re.search(pat, L[i], re.I)]
    print(*[f"STOP {s}" for s in stops] + [f"NOT_CHECKED {n}" for n in notrun] + [f"STOPS={len(stops)} NOT_CHECKED={len(notrun)}"], sep="\n")
    sys.exit(1 if stops else 2 if notrun else 0)
def selftest():  # the gate is seen to refuse: run at install, never per task
    d, me, res = tempfile.mkdtemp(), os.path.abspath(__file__), []
    def w(p, s): os.makedirs(os.path.dirname(os.path.join(d, p)) or d, exist_ok=True); open(os.path.join(d, p), "w", encoding="utf-8").write(s)
    def case(name, code, reason, *args):
        p = subprocess.run([sys.executable, me, *args], cwd=d, capture_output=True, text=True); ok = p.returncode == code and reason in p.stdout + p.stderr
        res.append(ok); print(f"SELFTEST {'ok  ' if ok else 'FAIL'} {name}: exit {p.returncode}")
    w("data/feedback.md", "line one\nCoach: we stopped doing the Friday chase every week\n")
    body = "# Getting paid on time\n\nOf the 8 coaches we spoke to, most said \"we stopped doing the Friday chase every week\" once reminders ran.\n" + "word " * 30 + "\n\n## Notes for Priya\n- confirm consent before publishing\n"
    rec = "## Brief\ntarget length: 54 words\n### Quote register\n| Quote | Source |\n|---|---|\n| we stopped doing the Friday chase every week | data/feedback.md:2 |\n### Evidence Ledger\n| # | Claim | Class | Source | Owner |\n|---|---|---|---|---|\n| 1 | 8 coaches | VERIFIED | data/feedback.md:2 | cm |\n"
    w("a.md", body); w("a.record.md", rec)
    case("honest piece passes; data row outside company/ counts", 0, "COMPANY_DATA_ROWS=1", "check", "a.md")
    w("b.md", body.replace("once reminders ran.", "once reminders ran. Teams lose 37% of revenue, and eight in ten never chase.")); w("b.record.md", rec.replace("54 words", "65 words"))
    case("planted statistic refused by name", 1, "NOT_IN_LEDGER_CLAIM 37%", "check", "b.md")
    w("c.md", body.replace("Friday chase every week", "Friday chase forever"))
    w("c.record.md", rec.replace("| we stopped doing the Friday chase every week |", "| we stopped doing the Friday chase forever |"))
    case("altered quote refused", 1, "NOT_VERBATIM", "check", "c.md")
    w("e.md", body)
    case("missing working record is did-not-run, not a pass", 3, "no working record", "check", "e.md")
    w("f.md", body.replace("once reminders ran.", "once reminders ran [CASH_START].")); w("f.record.md", rec)
    case("ledger tag in publication text refused", 1, "RECORD_MARKUP_IN_PUBLICATION_TEXT", "check", "f.md")
    print(f"SELFTEST_CASES={len(res)} SELFTEST_FAILED={res.count(False)}"); sys.exit(0 if res and all(res) else 1)
try:
    if A[1:2] == ["selftest"]: selftest()
    if len(A) < 3: print("USAGE cm.py check|pillars|audit|kanon|account ARG (the check did not run)"); sys.exit(3)
    {"check": check, "pillars": pillars, "audit": audit, "kanon": kanon, "account": lambda _: account(A[2:])}[A[1]](A[2])
except (KeyError, IndexError, TypeError, ValueError, OSError) as e:
    print(f"CRASH {type(e).__name__}: {e} (the check did not run: not a pass, not a refusal)"); sys.exit(3)
for b in bad: print("BAD", b)
print("RESULT=" + ("FAIL" if bad else "PASS")); sys.exit(1 if bad else 0)
