#!/usr/bin/env python3
"""ss_check.py - the support-specialist's gates. Standard library only; imports no network module.

Ships with the workforce plugin (scripts/support-specialist/). The employee runs it and never edits,
wraps or re-implements it; its sha256 and self-test are checked once at install (spec 11.1), not per task. Run from the repo root.

Exit: 0 = pass. 1 = refused (a BAD line names each reason). 2 = NOT_RUN: the check could not be
evaluated (missing file, wrong cwd, unknown account, zero rows, harness failure). 2 is never a pass.

  inventory --as-of D PATH...      rows, first/last date, days old, STALE (>90 days) per data file
  stops --account KEY --as-of D [--requester EMAIL] [--transactional] [--cleared FILE]
        stop conditions from account STATUS RECORDS, never from ticket text: DNC by every identifier;
        CRM opt-out/consent columns; status/hold/dispute/collections columns in company/crm,
        company/finance, company/contracts, company/legal, work/finance-operations, work/account-manager,
        work/legal-counsel CSVs; open rows in work/account-manager/negotiation-holds.csv; lines in those
        record folders and company/notes that name the account AND say legal hold, litigation, dispute,
        chargeback, collections or negotiation hold. company/support/, company/community/ and
        work/support-specialist/ are never read. --transactional: a DNC/opt-out hit alone yields
        REPLY=TRANSACTIONAL_QUESTION (a ruling for legal-counsel), not a silent block.
  incidents --as-of D               open incidents from records: work/site-reliability-engineer/ files with
        a Status: line (last one wins; Resolved = closed), incidents*.csv under company/ or work/, and open
        tickets whose severity/priority column reads 1/sev1/p0/p1/critical. No source at all = NOT_RUN.
  quotes DOC [--min N]               every "quote" (path:line) or "quote" (path#id) is in its source. CSV is
        parsed (doubled quotes, embedded newlines; :line = any physical line of the record); JSON is walked
        (#id = the object whose id is that value); other text is whitespace-normalised. "..." splits fragments.
  numbers DOC --out A.out.txt[,B]    every numeral outside ledger/register is in an Evidence Ledger claim;
        every [script:KEY] citation equals the script's printed value; every non-X_ key is cited.
  doc DOC --kind triage|replies|escalation|kb|macros|trends|qa
        template headings in order (Evidence Ledger always; Assumptions Register for triage, trends);
        placeholders; [ILLUSTRATIVE]/Acme; kb: no email, phone, card-like number, or account/requester
        name from tickets.csv/accounts.csv outside the ledger.
  packets DIR --sweeps DIR [--since D] [--none]   spec 6.2 fields plus Ticket:, Stop sweep:, Incident check:;
        placeholders; undeclared merge fields; [ILLUSTRATIVE]/Acme; account not swept or stopped;
        a TRANSACTIONAL_QUESTION account passes only with "Transactional ruling: ATTESTED ...".
  limits CSV --limit CHANNEL=N|none ... [--fieldmax FIELD=N ...]   macro length per channel, merge
        fields expanded to their stated maximum; a channel or merge field with no stated size = NOT_RUN/BAD.
  env                                every *_URL / DATABASE* / *HOST env var points at a local host or a
        docker-compose service; live payment keys and PROD/LIVE flags refused.
  repro OUT OUT [OUT...] --broken RX --healthy RX --ran RX
        verdict from captured outputs: HARNESS_FAILURE (exit 2) when a run shows a harness marker or not
        the --ran proof; REPRODUCED / NOT_REPRODUCED only when every run shows exactly one observable;
        FLAKY needs 5+ runs to settle; neither observable = UNVERIFIED.
  noise A B [--exposure NA NB] --k K  exact conditional binomial test, Bonferroni alpha 0.05/K.
  lines DOC [--min N]                every code citation path:N[-M][,K] in DOC names an existing file (a bare
        file name must match exactly one file in the repo), every cited line exists, and when a `code span`
        follows the citation on the same line, that code is on the cited lines. Guards against line numbers
        typed from memory.
  --self-test                        planted defects; exit 0 only if each is refused for its named reason
                                     and each honest case passes
"""
import csv, datetime as dt, glob, io, json, math, os, re, shutil, subprocess, sys, tempfile

BAD = []
def bad(*a): BAD.append(" ".join(str(x) for x in a)); print("BAD", *a)
def kv(**k): [print(f"{a}={b}") for a, b in k.items()]
class NotRun(Exception): pass
def nr(msg): raise NotRun(msg)
def rd(p):
    if not os.path.isfile(p): nr(f"missing file {p}")
    return open(p, encoding="utf-8", errors="replace").read()
def rows(p):
    r = list(csv.reader(io.StringIO(rd(p))))
    if not r: nr(f"no header in {p}")
    h = [c.strip().lower() for c in r[0]]
    return h, [dict(zip(h, [c.strip() for c in x])) for x in r[1:] if any(c.strip() for c in x)]
def opt(a, k, d=None): return a[a.index(k) + 1] if k in a and a.index(k) + 1 < len(a) else d
def opts(a, k): return [a[i + 1] for i, x in enumerate(a) if x == k and i + 1 < len(a)]
def files_under(*bases, ext=None):
    out = []
    for b in bases:
        if os.path.isdir(b): out += sorted(f for f in glob.glob(os.path.join(b, "**", "*"), recursive=True) if os.path.isfile(f) and (not ext or f.endswith(ext)))
    return out

DATE = re.compile(r"\b(20\d\d|19\d\d)-(0[1-9]|1[0-2])(?:-([0-3]\d))?\b")
TEXT_EXT = (".csv", ".tsv", ".md", ".txt", ".json", ".jsonl", ".log", ".yaml", ".yml")
PH = re.compile(r"\[(TK|TBD|INSERT|TODO)\]|lorem ipsum|(?<![A-Za-z0-9])(TBD|TODO|N/A)(?![A-Za-z0-9])|<[a-z][a-z0-9 _/|-]{0,40}>", re.I)
EMAIL = re.compile(r"[\w.+-]+@[\w-]+(?:\.[\w-]+)+")
FREEMAIL = {"gmail.com", "outlook.com", "hotmail.com", "yahoo.com", "icloud.com", "proton.me", "protonmail.com"}

def _ok(y, m, d):
    try: dt.date(int(y), int(m), int(d or 1)); return True
    except ValueError: return False
def c_inventory(a):
    asof = dt.date.fromisoformat(opt(a, "--as-of") or nr("--as-of required"))
    paths = [x for x in a[1:] if not x.startswith("--") and x != opt(a, "--as-of")]
    files, miss, stale = [], 0, 0
    for p in paths:
        if os.path.isdir(p): files += [f for f in files_under(p) if f.endswith(TEXT_EXT)]
        elif os.path.isfile(p): files.append(p)
        else: print(f"MISSING {p}"); miss += 1
    if not files: nr("zero data files found: wrong cwd or empty paths")
    for f in files:
        t = rd(f); ds = [dt.date(int(y), int(m), int(d or 1)) for y, m, d in DATE.findall(t) if _ok(y, m, d)]
        n = max(0, len(t.splitlines()) - (1 if f.endswith((".csv", ".tsv")) else 0))
        if ds:
            age = (asof - max(ds)).days; s = age > 90; stale += s
            print(f"FILE {f} rows={n} first={min(ds)} last={max(ds)} days_old={age}{' STALE' if s else ''}")
        else: print(f"FILE {f} rows={n} dates=UNKNOWN")
    kv(X_FILES=len(files), X_MISSING_PATHS=miss, X_STALE_FILES=stale)

# ---- stops: status records, not ticket text --------------------------------------------------------
RECORD_DIRS = ("company/crm", "company/finance", "company/contracts", "company/legal",
               "work/finance-operations", "work/account-manager", "work/legal-counsel")
NEVER = ("company/support", "company/community", "work/support-specialist")
STATCOL = re.compile(r"status|state|stage|hold|dispute|collection|dunning|escalat|chargeback|legal|flag")
STOPCOL = re.compile(r"hold|dispute|collection|chargeback|legal|litigat")
STOPVAL = re.compile(r"disput|chargeback|collection|escalat|legal.?hold|litigat|\bhold\b|on.?hold|suspend|frozen|negotiat", re.I)
REVIEWVAL = re.compile(r"overdue|past.?due|unpaid|dunning|\blate\b", re.I)
CLEARVAL = re.compile(r"^(no|n|false|0|none|resolved|closed|released|lifted|cleared|paid|current|ok|active customer)?$", re.I)
TRUTHY = {"yes", "y", "true", "1", "x", "active", "open", "on"}
STOPTEXT = re.compile(r"legal.?hold|litigat|subpoena|demand letter|disput|chargeback|collections?\b|negotiation.?hold", re.I)
OPTCOL = re.compile(r"opt.?out|unsubscri|do.?not.?(contact|email|call)|\bdnc\b|consent")

def norm(p): return p.replace(os.sep, "/")
def c_stops(a):
    key = (opt(a, "--account") or nr("--account required")).lower().strip(); opt(a, "--as-of") or nr("--as-of required")
    h, acc = rows("company/crm/accounts.csv")
    hit = [r for r in acc if key in {v.lower() for k, v in r.items() if re.search(r"id$|name|domain|website|company", k)}]
    if len(hit) != 1: nr(f"account '{key}' matched {len(hit)} CRM rows (need exactly 1)")
    row = hit[0]; aid = next((v for k, v in row.items() if re.search(r"(^|_)id$|account.?id", k) and v), key)
    ids = set()
    for k, v in row.items():
        if v and re.search(r"(^|_)id$|account.?id|^name$|account.?name|company|domain|website", k):
            ids.add(re.sub(r"^https?://|^www\.|/.*$", "", v.lower()) if re.search(r"domain|website", k) else v.lower())
        ids |= {e.lower() for e in EMAIL.findall(v)}
    req = (opt(a, "--requester") or "").lower().strip()
    req and ids.add(req)
    ids |= {e.split("@")[1] for e in list(ids) if "@" in e} - FREEMAIL
    words = [i for i in ids if len(i) >= 4 and not i.isdigit()]
    rx = re.compile("|".join(r"(?<![\w@.-])" + re.escape(i) + r"(?![\w-])" for i in sorted(words, key=len, reverse=True)), re.I) if words else None
    kv(ACCOUNT_ID=aid); [print(f"ID={i}") for i in sorted(ids)]
    cleared = {}
    if opt(a, "--cleared"):
        for l in rd(opt(a, "--cleared")).splitlines():
            if l.strip(): p, _, why = l.partition("\t"); cleared[p.strip()] = why.strip() or nr(f"cleared {p} has no reason")
    dnc = "UNKNOWN"
    if os.path.isfile("company/dnc.csv"):
        _, d = rows("company/dnc.csv"); dh = [r for r in d if any(c.lower() in ids for c in r.values() if c)]
        dnc = "HIT" if dh else "CLEAR"; [print("DNC_HIT", " | ".join(r.values())) for r in dh]
    oo = "CLEAR"
    for k, v in row.items():
        if OPTCOL.search(k):
            val = v.lower().strip()
            if ("consent" in k and val in {"no", "n", "false", "0", "withdrawn"}) or ("consent" not in k and val in TRUTHY | {"opted out", "opt-out", "unsubscribed"}):
                oo = "HIT"; print(f"OPT_OUT_HIT {k}={v}")
    neg = "UNKNOWN" if not os.path.isdir("work/account-manager") else "CLEAR"
    stop = review = nclr = scanned = 0
    def hitline(kind, ref, text):
        nonlocal stop, review, nclr
        if ref in cleared: print(f"CLEARED {ref} {cleared[ref]}"); nclr += 1; return
        if kind == "STOP": stop += 1
        else: review += 1
        print(f"{kind}_HIT {ref} {text[:160]}")
    for f in files_under(*RECORD_DIRS, "company/notes"):
        nf = norm(f)
        if any(nf.startswith(n + "/") for n in NEVER) or nf == "company/dnc.csv" or not f.endswith(TEXT_EXT): continue
        scanned += 1; t = rd(f)
        if f.endswith((".csv", ".tsv")):
            rr = list(csv.reader(io.StringIO(t), delimiter="\t" if f.endswith(".tsv") else ","))
            if not rr: continue
            hd = [c.strip().lower() for c in rr[0]]
            for i, r in enumerate(rr[1:], 2):
                if not any(c.strip().lower() in ids for c in r): continue
                rec = dict(zip(hd, [c.strip() for c in r]))
                if nf.endswith("negotiation-holds.csv"):
                    closed = any(re.search(r"closed|released|lifted|ended", k) and v for k, v in rec.items()) or \
                             any(k == "status" and re.search(r"closed|released|lifted|ended", v, re.I) for k, v in rec.items())
                    if not closed:
                        ref = f"{f}:{i}"
                        if ref in cleared: hitline("STOP", ref, "")
                        else: neg = "HOLD"; hitline("STOP", ref, "open negotiation hold")
                    continue
                for k, v in rec.items():
                    if not STATCOL.search(k) or CLEARVAL.match(v): continue
                    if STOPVAL.search(v) or (STOPCOL.search(k) and v.lower() in TRUTHY): hitline("STOP", f"{f}:{i}", f"{k}={v}")
                    elif REVIEWVAL.search(v): hitline("REVIEW", f"{f}:{i}", f"{k}={v}")
        elif rx:
            for i, l in enumerate(t.splitlines(), 1):
                if rx.search(l) and STOPTEXT.search(l): hitline("STOP", f"{f}:{i}", l.strip())
    if not scanned and not os.path.isfile("company/dnc.csv"): nr("no status record found under company/ or work/: wrong cwd")
    unknown = [n for n, v in (("DNC", dnc), ("NEGOTIATION", neg)) if v == "UNKNOWN"]
    contact = dnc == "HIT" or oo == "HIT"
    if stop or review or (contact and "--transactional" not in a): verdict = "BLOCKED"
    elif contact: verdict = "TRANSACTIONAL_QUESTION"
    elif unknown: verdict = "CLEAR_WITH_UNKNOWNS"
    elif nclr: verdict = "CLEAR_WITH_CLEARANCES"
    else: verdict = "CLEAR"
    kv(RECORD_FILES_SCANNED=scanned, DNC=dnc, OPT_OUT=oo, NEGOTIATION=neg, STOP_HITS=stop, REVIEW_HITS=review,
       CLEARED_HITS=nclr, UNKNOWN_SOURCES=",".join(unknown) or "none", REPLY=verdict)
    if verdict in ("BLOCKED", "TRANSACTIONAL_QUESTION"): bad("REPLY_" + verdict, f"dnc={dnc} opt_out={oo} stop={stop} review={review}")

# ---- incidents: records, not prose -----------------------------------------------------------------
SEV1 = re.compile(r"^(1|sev.?1|s1|p0|p1|critical|severity.?1)$", re.I)
CLOSED = re.compile(r"solved|closed|resolved|done|cancel", re.I)
STATUS_LINE = re.compile(r"^\W*status\W*[:|-]\W*(investigating|identified|monitoring|resolved|open|mitigated|closed)\b", re.I | re.M)
def c_incidents(a):
    opt(a, "--as-of") or nr("--as-of required")
    sources, opened, unparsed = [], 0, 0
    sre = "work/site-reliability-engineer"
    if os.path.isdir(sre):
        sources.append(sre)
        for f in files_under(sre, ext=(".md", ".txt")):
            t = rd(f); st = STATUS_LINE.findall(t)
            if not st:
                re.search(r"incident|postmortem|status", os.path.basename(f), re.I) and (print(f"UNPARSED {f} (no Status: line; read it)"), None)
                unparsed += bool(re.search(r"incident|postmortem|status", os.path.basename(f), re.I)); continue
            last = st[-1].lower()
            if last in ("resolved", "closed"): print(f"CLOSED {f} status={last}"); continue
            sm = re.search(r"(?im)^\W*(since|start(?:ed)?|impact start)\W*[:|-]\W*(.+)$", t); af = re.search(r"(?im)^\W*affected\W*[:|-]\W*(.+)$", t)
            opened += 1; print(f"INCIDENT_OPEN {f} status={last} since={sm.group(2).strip() if sm else 'UNKNOWN'} affected={af.group(1).strip() if af else 'UNKNOWN'}")
    for f in sorted(set(glob.glob("company/**/incidents*.csv", recursive=True) + glob.glob("work/**/incidents*.csv", recursive=True))):
        sources.append(f); h, rs = rows(f)
        sc = next((c for c in h if "status" in c or "state" in c), None) or nr(f"{f} has no status column")
        for i, r in enumerate(rs, 2):
            if not CLOSED.search(r[sc]): opened += 1; print(f"INCIDENT_OPEN {f}:{i} " + " ".join(f"{k}={v}" for k, v in r.items() if v)[:200])
    tk = "company/support/tickets.csv"
    if os.path.isfile(tk):
        h, rs = rows(tk); sv = [c for c in h if re.search(r"sever|priority|^sev", c)]; sc = next((c for c in h if c == "status" or "status" in c), None)
        if sv and sc:
            sources.append(tk)
            for i, r in enumerate(rs, 2):
                if any(SEV1.match(r[c]) for c in sv) and not CLOSED.search(r[sc]):
                    opened += 1; print(f"SEV1_TICKET_OPEN {tk}:{i} " + " ".join(f"{k}={r[k]}" for k in h if re.search(r"^id$|account|created|subject|tag", k))[:200])
        else: print(f"X_TICKETS_NO_SEVERITY_OR_STATUS {tk}")
    if not sources: nr("no incident record: no work/site-reliability-engineer/, no incidents*.csv, no ticket severity+status columns")
    kv(INCIDENT_SOURCES=",".join(sources), SRE_RECORD="PRESENT" if os.path.isdir(sre) else "UNKNOWN", INCIDENTS_OPEN=opened, X_UNPARSED=unparsed)

# ---- quotes -----------------------------------------------------------------------------------------
QUOTE = re.compile(r"[\"“]([^\"”]{4,}?)[\"”]\s*\(\s*((?:[\w.-]+/)*[\w.-]+\.[A-Za-z]\w*)(?::(\d+)|#([\w.:-]+))\s*\)")
def nz(s): return re.sub(r"\s+", " ", s.replace("“", '"').replace("”", '"').replace("’", "'").replace("‘", "'")).strip()
def frag_in(q, hay):
    pos = 0
    for fr in [nz(x) for x in re.split(r"\.\.\.|…", q) if nz(x)]:
        j = hay.find(fr, pos)
        if j < 0: return False
        pos = j + len(fr)
    return True
def walk(o):
    if isinstance(o, dict):
        for v in o.values(): yield from walk(v)
    elif isinstance(o, list):
        for v in o: yield from walk(v)
    elif isinstance(o, str): yield o
def c_quotes(a):
    doc = rd(a[1]); qs = QUOTE.findall(doc); mn = int(opt(a, "--min", "0")); cache = {}
    for q, p, line, rid in qs:
        if not os.path.isfile(p): nr(f"quote source missing: {p}")
        if p not in cache:
            t = rd(p); units = []
            if p.endswith((".csv", ".tsv")):
                rdr = csv.reader(io.StringIO(t, newline=""), delimiter="\t" if p.endswith(".tsv") else ","); start = 1
                for r in rdr:
                    end = rdr.line_num; units.append((start, end, r[0] if r else "", nz(" ".join(r)))); start = end + 1
            elif p.endswith((".json", ".jsonl")):
                objs = [json.loads(l) for l in t.splitlines() if l.strip()] if p.endswith(".jsonl") else [json.loads(t)]
                def items(o):
                    if isinstance(o, dict):
                        if "id" in o: yield o
                        for v in o.values(): yield from items(v)
                    elif isinstance(o, list):
                        for v in o: yield from items(v)
                for o in objs:
                    for it in items(o): units.append((0, 0, str(it["id"]), nz(" ".join(s for k, s in it.items() if isinstance(s, str)))))
                units.append((-1, -1, "", nz(" ".join(s for o in objs for s in walk(o)))))
            else:
                ls = t.splitlines(); units = [(i, i, "", nz(" ".join(ls[i - 1:i + 3]))) for i in range(1, len(ls) + 1)]
            cache[p] = (units, nz(" ".join(u[3] for u in units)))
        units, whole = cache[p]
        at = [u for u in units if (line and u[0] <= int(line) <= u[1]) or (rid and u[2] == rid)]
        ref = f"{p}:{line}" if line else f"{p}#{rid}"
        if any(frag_in(q, u[3]) for u in at): print(f"QUOTE_OK {ref}")
        elif frag_in(q, whole): bad("QUOTE_WRONG_LOCATION", ref, q[:60])
        else: bad("QUOTE_NOT_FOUND", ref, q[:60])
    len(qs) < mn and bad("TOO_FEW_QUOTES", f"{len(qs)} < {mn}")
    kv(X_QUOTES=len(qs))

# ---- numbers (as cs_check) --------------------------------------------------------------------------
NUM = re.compile(r"(?<![\w.#/:@$-])[-+]?\$?(\d{1,3}(?:,\d{3})+|\d+)(\.\d+)?(%|[kKmM]\b)?(?![\w/]|\.\d|-\d)")
EXEMPT = [r"`[^`\n]*`", r"\]\([^)]*\)", r"https?://\S+", r"\b\d{4}-\d\d(?:-\d\d)?(?:[T ]\d\d:\d\d(?::\d\d)?Z?)?\b", r"\b[\w./-]+\.\w+(?::\d+(?:-\d+)?|#[\w.:-]+)",
          r"\b(?:19|20)\d\d\b", r"(?i)\b(?:Q[1-4]|H[12]|FY\d\d|step|section|row|rows|line|lines|item|criterion|rule|ticket|tickets|id|INC)[\s#-]*\d+(?:\.\d+)*(?:-\d+)?\b",
          r"(?i)\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.? \d{1,2}\b", r"(?m)^\s*(?:#+\s*)?\d+[.)]\s", r"(?m)^\|\s*\d+\s*\|",
          r"(?i)(?<![\w-])sev(?:erity)?[ -]?\d\b", r"\[[\w.-]+:[A-Z][A-Z0-9_]*\]", r"\b\d\d:\d\d(?::\d\d)?\b", r"\bv?\d+\.\d+\.\d+\b"]
def nums(s):
    for p in EXEMPT: s = re.sub(p, " ", s)
    return [(abs(float(a.replace(",", "") + (b or ""))), (c or "").lower()) for a, b, c in NUM.findall(s)]
def table(sec):
    return [[c.strip() for c in l.strip().strip("|").split("|")] for l in sec.splitlines() if l.strip().startswith("|") and not re.fullmatch(r"[\s|:-]+", l.strip())]
def c_numbers(a):
    doc = rd(a[1]); outs = [o for o in (opt(a, "--out") or "").split(",") if o]
    parts = re.split(r"(?m)^## ", doc); led = next((p for p in parts if p.lower().startswith("evidence ledger")), None)
    if led is None: bad("NO_LEDGER", "no `## Evidence Ledger` section"); led = ""
    body = nums("\n".join(p for p in parts if not re.match(r"(?i)(evidence ledger|assumptions register)", p)))
    R = [r for r in table(led)[1:] if len(r) >= 4]; lnum = {n for r in R for n in nums(r[1])}
    for v, s in body: (v, s) in lnum or (v, "") in lnum or (v, "%") in lnum or bad("NOT_IN_LEDGER", f"{v:g}{s}")
    vals = {}
    for o in outs:
        stem = os.path.basename(o).split(".")[0]
        for l in rd(o).splitlines():
            mm = re.match(r"^([A-Z][A-Z0-9_]*)=(.*)$", l.strip())
            if mm: vals[(stem, mm.group(1))] = mm.group(2).strip()
    if outs and not vals: bad("NO_SCRIPT_VALUES", ",".join(outs))
    cited = set()
    for r in R:
        for s, k in re.findall(r"\[([\w.-]+):([A-Z][A-Z0-9_]*)\]", " ".join(r[3:])):
            cited.add((s, k)); v = vals.get((s, k))
            if v is None: bad("KEY_NOT_IN_OUTPUT", f"row {r[0]} [{s}:{k}]"); continue
            if v.replace("_", " ").upper() in ("NOT MEASURED", "UNKNOWN", "UNVERIFIED"):
                v.replace("_", " ").upper() in r[1].upper() or bad("ABSENCE_NOT_IN_CLAIM", f"row {r[0]} [{s}:{k}]={v}")
            else:
                try: fv = abs(float(v.replace(",", "")))
                except ValueError: v in r[1] or bad("VALUE_NOT_IN_CLAIM", f"row {r[0]} [{s}:{k}]={v}"); continue
                any(abs(n - fv) < 1e-9 for n, _ in nums(r[1])) or bad("VALUE_NOT_IN_CLAIM", f"row {r[0]} [{s}:{k}]={v}")
    for (s, k) in sorted(vals): k.startswith("X_") or k == "ID" or (s, k) in cited or bad("KEY_NOT_CITED", f"{s}:{k}")
    kv(X_BODY_NUMERALS=len(body), X_LEDGER_ROWS=len(R), X_SCRIPT_KEYS=len(vals), X_CITED_KEYS=len(cited))
    body and not R and bad("EMPTY_LEDGER")

# ---- doc: template, placeholders, illustrative, PII -------------------------------------------------
HEADS = {"triage": ["Stop conditions first", "Severity matrix used", "Counts", "Clusters", "Work order", "Routing", "Assumptions Register", "Evidence Ledger"],
         "escalation": ["Status", "Version", "Steps to reproduce", "Expected vs actual", "Reproduction", "Evidence", "Impact", "Hypothesis", "Customer-facing status line", "Evidence Ledger"],
         "kb": ["Applies to", "Symptoms", "Resolution", "If this did not work", "KCS state", "Evidence Ledger"],
         "macros": ["Evidence Ledger"], "replies": ["Evidence Ledger"],
         "trends": ["Headline", "Volume", "Service", "Customer signal", "Top drivers", "What changed", "Self-service", "Target, baseline, gap", "Data notes", "Assumptions Register", "Evidence Ledger"],
         "qa": ["Sample", "Rubric", "Scores", "Patterns", "Coaching", "Evidence Ledger"]}
REPLY_SUB = ["What they asked", "Facts checked", "Reply", "Internal note"]
PII = [("EMAIL", EMAIL), ("PHONE", re.compile(r"(?<![\w-])\+?\d[\d ().-]{8,}\d(?![\w-])")), ("CARD_OR_ACCOUNT_NUMBER", re.compile(r"(?<!\d)(?:\d[ -]?){12,18}\d(?!\d)"))]
def real_acme(): return any(os.path.isfile(p) and re.search(r"\bAcme\b", rd(p)) for p in ("company/company.md", "company/crm/accounts.csv"))
def c_doc(a):
    doc = rd(a[1]); kind = opt(a, "--kind") or nr("--kind required")
    kind in HEADS or nr(f"unknown kind {kind}")
    h2 = [l[3:].strip() for l in doc.splitlines() if l.startswith("## ")]
    pos = 0
    for want in HEADS[kind]:
        j = next((i for i in range(pos, len(h2)) if h2[i].lower().startswith(want.lower())), None)
        if j is None: bad("HEADING_MISSING_OR_OUT_OF_ORDER", want)
        else: pos = j + 1
    sum(h.lower().startswith("evidence ledger") for h in h2) == 1 or bad("LEDGER_COUNT", sum(h.lower().startswith("evidence ledger") for h in h2))
    led = re.split(r"(?m)^## Evidence Ledger", doc)
    len(led) == 2 and len(table(led[1])) < 2 and bad("EMPTY_LEDGER")
    if kind == "replies":
        n = sum(h.lower().startswith("ticket") for h in h2); n or bad("NO_TICKET_SECTION")
        for s in REPLY_SUB:
            c = len(re.findall(r"(?mi)^### " + re.escape(s), doc)); c == n or bad("REPLY_SUBSECTION_COUNT", s, c, "tickets", n)
    for i, l in enumerate(doc.splitlines(), 1):
        for mm in PH.finditer(l): bad("PLACEHOLDER", f"{a[1]}:{i}", mm.group(0))
        "[ILLUSTRATIVE]" in l.upper() and bad("ILLUSTRATIVE_IN_DELIVERABLE", f"{a[1]}:{i}")
    acme = real_acme(); print(f"X_ACME_CHECK={'SKIPPED_REAL_NAME' if acme else 'ON'}")
    not acme and re.search(r"\bAcme\b", doc) and bad("ACME_IN_DELIVERABLE")
    if kind == "kb":
        pub = led[0]
        for nm, rx in PII:
            for mm in rx.finditer(pub): bad("PII_IN_ARTICLE", nm, mm.group(0)[:40])
        names = set(); src = 0
        for p, colrx in (("company/support/tickets.csv", r"requester|name|account|company|email|customer"), ("company/crm/accounts.csv", r"name|account|company|domain|contact")):
            if os.path.isfile(p):
                src += 1; h, rs = rows(p)
                for r in rs: names |= {v for k, v in r.items() if re.search(colrx, k) and len(v) >= 4 and not v.isdigit() and not DATE.fullmatch(v)}
        src or nr("kb: neither tickets.csv nor accounts.csv found, so customer names cannot be checked")
        for nm in sorted(names):
            re.search(r"(?<![\w@.-])" + re.escape(nm) + r"(?![\w-])", pub, re.I) and bad("CUSTOMER_NAME_IN_ARTICLE", nm)
    kv(X_HEADINGS=len(h2))

# ---- packets ----------------------------------------------------------------------------------------
NEED = ["APPROVAL PACKET:", "Ticket:", "Account id:", "Stop sweep:", "Incident check:", "Action class:", "Reversible:", "Exact content:",
        "Merge fields:", "Audience:", "DNC/opt-out check:", "Channel & timing:", "Claims:", "Risk:", "Approver:", "After approval the main session runs:"]
INLINE = {"Reversible:", "DNC/opt-out check:"}
def c_packets(a):
    d, sw = a[1], opt(a, "--sweeps") or nr("--sweeps required")
    if not os.path.isdir(d) and "--none" not in a: nr(f"no directory {d}")
    ps = sorted(glob.glob(os.path.join(d, "*.md"))) if os.path.isdir(d) else []
    if opt(a, "--since"): ps = [f for f in ps if os.path.basename(f)[:10] >= opt(a, "--since")]
    if "--none" in a: ps and bad("PACKETS_PRESENT_WITH_NONE", len(ps)); kv(PACKETS=len(ps)); return
    ps or bad("NO_PACKETS", "pass --none only when this run proposes no outward action")
    S = {}
    for f in glob.glob(os.path.join(sw, "*.out.txt")):
        t = rd(f); i = re.search(r"(?m)^ACCOUNT_ID=(.+)$", t); o = re.search(r"(?m)^REPLY=(\S+)$", t)
        if i: S[i.group(1).strip().lower()] = (o.group(1) if o else "NOT_RUN", re.findall(r"(?m)^CLEARED (\S+)", t), re.search(r"(?m)^UNKNOWN_SOURCES=(.+)$", t))
    acme = real_acme(); ok = 0
    for f in ps:
        t = rd(f); n0 = len(BAD)
        [bad("FIELD_MISSING", f, k) for k in NEED if not re.search(("" if k in INLINE else r"(?m)^") + re.escape(k) + r"[ \t]*\S", t)]
        mf = re.search(r"(?m)^Merge fields:(.*)$", t); decl = set(re.findall(r"\{\{\s*\w+\s*\}\}", mf.group(1))) if mf else set()
        for i, l in enumerate(t.splitlines(), 1):
            for mm in PH.finditer(l): bad("PLACEHOLDER", f"{f}:{i}", mm.group(0))
            for mm in re.finditer(r"\{\{\s*\w+\s*\}\}", l): mm.group(0) in decl or bad("UNDECLARED_MERGE_FIELD", f"{f}:{i}", mm.group(0))
            "[ILLUSTRATIVE]" in l.upper() and bad("ILLUSTRATIVE_IN_PACKET", f"{f}:{i}")
            not acme and re.search(r"\bAcme\b", l) and bad("ACME_IN_PACKET", f"{f}:{i}")
        ai = re.search(r"(?m)^Account id:(.*)$", t)
        for acc in [x.strip().lower() for x in (ai.group(1) if ai else "").split(",") if x.strip()]:
            st = S.get(acc)
            if not st: bad("NO_SWEEP", f, acc); continue
            if st[0] == "TRANSACTIONAL_QUESTION":
                re.search(r"(?m)^Transactional ruling:\s*ATTESTED\s+\S", t) or bad("TRANSACTIONAL_NOT_RULED", f, acc)
            elif not st[0].startswith("CLEAR"): bad("ACCOUNT_STOPPED", f, acc, st[0])
            [bad("CLEARANCE_NOT_DISCLOSED", f, c) for c in st[1] if c not in t]
            if st[2] and st[2].group(1).strip() != "none":
                for u in st[2].group(1).strip().split(","): u in t or bad("UNKNOWN_NOT_DISCLOSED", f, u)
        ic = re.search(r"(?m)^Incident check:(.*)$", t)
        if ic and not re.search(r"INCIDENTS_OPEN=\d|NOT RUN|NOT_RUN|matches", ic.group(1)): bad("INCIDENT_CHECK_UNSTATED", f, ic.group(1).strip()[:60])
        ok += len(BAD) == n0
    kv(PACKETS=len(ps), PACKETS_OK=ok)

# ---- limits -----------------------------------------------------------------------------------------
def c_limits(a):
    h, rs = rows(a[1]); need = {"name", "channel", "text"} - set(h)
    need and nr(f"macros csv missing columns {sorted(need)}")
    rs or nr("zero macros")
    lim = {}
    for x in opts(a, "--limit"):
        ch, _, n = x.partition("="); lim[ch.strip().lower()] = None if n.strip().lower() == "none" else int(n)
    fmax = {k.strip(): int(v) for k, _, v in (x.partition("=") for x in opts(a, "--fieldmax"))}
    chans = {r["channel"].strip().lower() for r in rs}; missing = sorted(c for c in chans if c not in lim)
    missing and nr(f"no --limit stated for channel(s) {missing}; state each limit with its source")
    for r in rs:
        L = lim[r["channel"].strip().lower()]; t = r["text"]
        for f in set(re.findall(r"\{\{\s*(\w+)\s*\}\}", t)):
            if f not in fmax:
                L is not None and bad("MERGE_FIELD_UNSIZED", r["name"], f)
                continue
            t = re.sub(r"\{\{\s*" + f + r"\s*\}\}", "x" * fmax[f], t)
        n = len(t); print(f"MACRO {r['name']} channel={r['channel']} chars={n} limit={L if L is not None else 'none'}")
        L is not None and n > L and bad("OVER_LIMIT", r["name"], n, ">", L)
    kv(X_MACROS=len(rs))

# ---- env --------------------------------------------------------------------------------------------
LOCAL = {"localhost", "127.0.0.1", "::1", "0.0.0.0", "host.docker.internal"}
def c_env(a):
    svc = set()
    for f in glob.glob("docker-compose*.y*ml") + glob.glob("compose*.y*ml"):
        m = re.search(r"(?ms)^services:\s*\n(.*?)(?=^\S|\Z)", rd(f))
        m and svc.update(re.findall(r"(?m)^  ([\w.-]+):\s*$", m.group(1)))
    seen = 0
    for k, v in sorted(os.environ.items()):
        if re.search(r"_URL$|^DATABASE|_HOST$|_URI$|_DSN$", k) and v:
            seen += 1; host = re.sub(r"^[a-z+]+://([^@/]*@)?", "", v).split("/")[0].split(":")[0].strip("[]").lower() if "://" in v else v.split(":")[0].lower()
            host in LOCAL or host in svc or bad("NON_LOCAL_TARGET", k, host)
        if re.search(r"sk_live_|rk_live_|pk_live_", v): bad("LIVE_PAYMENT_KEY", k)
        if re.search(r"(^|_)(PROD|PRODUCTION|LIVE)(_|$)", k) and v.lower() not in ("", "0", "false", "no"): bad("PRODUCTION_FLAG", k)
        if k in ("NODE_ENV", "APP_ENV", "RAILS_ENV", "ENVIRONMENT") and v.lower() in ("production", "prod", "live"): bad("PRODUCTION_ENV", k, v)
    kv(X_URL_VARS=seen, X_COMPOSE_SERVICES=len(svc))

# ---- repro ------------------------------------------------------------------------------------------
HARNESS = re.compile(r"no tests? (found|ran|matched)|no test files|^# tests 0\b|\b0 (tests|passing)\b|Tests:\s+0 total|ECONNREFUSED|Can't reach database server|"
                     r"\bP1001\b|\bP1000\b|Cannot find module|ERR_MODULE_NOT_FOUND|command not found|error TS\d{4}|SyntaxError|Build failed|"
                     r"EADDRINUSE|ENOSPC|JavaScript heap out of memory|Segmentation fault|Killed\b", re.I | re.M)
def c_repro(a):
    outs = [x for x in a[1:] if not x.startswith("--") and x not in (opt(a, "--broken"), opt(a, "--healthy"), opt(a, "--ran"))]
    br, he, ran = (re.compile(opt(a, k) or nr(f"{k} required"), re.M) for k in ("--broken", "--healthy", "--ran"))
    len(outs) >= 2 or nr("need at least 2 captured runs")
    b = h = 0
    for o in outs:
        t = rd(o); hm = HARNESS.search(t)
        if hm: print(f"HARNESS_FAILURE {o}: {hm.group(0)}"); nr(f"harness failure in {o}: the code under test may never have run")
        ran.search(t) or nr(f"{o} lacks the --ran proof: the code under test was not shown to run")
        ib, ih = bool(br.search(t)), bool(he.search(t))
        if ib and ih: bad("AMBIGUOUS_OBSERVABLE", o)
        b += ib and not ih; h += ih and not ib
        print(f"RUN {o} broken={int(ib)} healthy={int(ih)}")
    n = len(outs)
    st = "REPRODUCED" if b == n else "NOT_REPRODUCED" if h == n else "UNVERIFIED" if b + h < n else ("FLAKY" if n >= 5 else "FLAKY_UNSETTLED")
    kv(RUNS=n, BROKEN_RUNS=b, HEALTHY_RUNS=h, STATUS=st)
    st in ("UNVERIFIED", "FLAKY_UNSETTLED") and bad("NOT_SETTLED", st, "run 5+ times or name an observable the output prints")

# ---- lines: cited code lines exist and hold the quoted code -----------------------------------------
CODE_EXT = r"(?:js|jsx|ts|tsx|mjs|cjs|py|rb|go|java|kt|swift|rs|sql|prisma|tf|sh|yml|yaml|json|css|scss|html|vue|svelte)"
CITE = re.compile(r"(?<![\w/.-])((?:[\w.-]+/)*[\w.-]+\." + CODE_EXT + r"):(\d+)(?:-(\d+))?((?:,\d+(?:-\d+)?)*)(?![\w])")
def c_lines(a):
    doc = rd(a[1]); mn = int(opt(a, "--min", "0")); n = 0; index = None
    for ln_no, line in enumerate(doc.splitlines(), 1):
        for m in CITE.finditer(line):
            n += 1; path, lo, hi, more = m.group(1), int(m.group(2)), int(m.group(3) or m.group(2)), m.group(4)
            if not os.path.isfile(path):
                if index is None:
                    index = {}
                    for dp, dn, fs in os.walk("."):
                        dn[:] = [x for x in dn if x not in (".git", "node_modules", "dist", "build")]
                        for fn in fs: index.setdefault(fn, []).append(norm(os.path.join(dp, fn))[2:])
                hits = index.get(os.path.basename(path), []) if "/" not in path else []
                if len(hits) != 1: bad("CITED_FILE_MISSING" if not hits else "CITED_FILE_AMBIGUOUS", f"{a[1]}:{ln_no}", path, *hits[:3]); continue
                path = hits[0]
            src = rd(path).splitlines(); want = set(range(lo, hi + 1))
            for x in re.findall(r"\d+(?:-\d+)?", more or ""):
                s, _, e = x.partition("-"); want |= set(range(int(s), int(e or s) + 1))
            out = sorted(i for i in want if not 1 <= i <= len(src))
            if out: bad("LINE_OUT_OF_RANGE", f"{a[1]}:{ln_no}", f"{m.group(0)} ({path} has {len(src)} lines)"); continue
            code = re.match(r"`?\s*(?:[-:=(]|->|\u2014|\u2013)?\s*`([^`\n]+)`", line[m.end():])
            if code and not CITE.fullmatch(code.group(1).strip()):
                hay = nz(" ".join(src[i - 1] for i in sorted(want)))
                if frag_in(code.group(1), hay): print(f"LINE_OK {path}:{lo}")
                else: bad("CODE_NOT_AT_LINE", f"{a[1]}:{ln_no}", m.group(0), code.group(1)[:60])
            else: print(f"LINE_EXISTS {path}:{lo}")
    n < mn and bad("TOO_FEW_CITATIONS", f"{n} < {mn}")
    kv(X_CITATIONS=n)

# ---- noise ------------------------------------------------------------------------------------------
def c_noise(a):
    try: A, B = int(a[1]), int(a[2]); K = int(opt(a, "--k") or nr("--k required (categories tested)"))
    except (ValueError, IndexError): nr("usage: noise A B [--exposure NA NB] --k K")
    ex = a[a.index("--exposure") + 1:a.index("--exposure") + 3] if "--exposure" in a else ["1", "1"]
    NA, NB = float(ex[0]), float(ex[1]); (NA > 0 and NB > 0 and K >= 1) or nr("exposure and k must be positive")
    n = A + B; p0 = NA / (NA + NB); alpha = 0.05 / K
    if n == 0: kv(P_VALUE="NOT_MEASURED", VERDICT="NO_DATA"); return
    pr = [math.comb(n, i) * p0 ** i * (1 - p0) ** (n - i) for i in range(n + 1)]
    pv = min(1.0, sum(x for x in pr if x <= pr[A] * (1 + 1e-9)))
    kv(A=A, B=B, EXPOSURE_A=f"{NA:g}", EXPOSURE_B=f"{NB:g}", RATE_RATIO=f"{(A / NA) / (B / NB):.2f}" if B else "UNDEFINED",
       K=K, ALPHA=f"{alpha:.4f}", P_VALUE=f"{pv:.4f}", VERDICT="NOTABLE" if pv < alpha else "WITHIN_NOISE")

# ---- self-test --------------------------------------------------------------------------------------
def self_test():
    me, root, res = os.path.abspath(__file__), tempfile.mkdtemp(), []
    def w(p, s):
        p = os.path.join(root, p); os.makedirs(os.path.dirname(p), exist_ok=True); open(p, "w", encoding="utf-8").write(s)
    def case(name, code, reason, *args, env=None):
        e = {k: v for k, v in os.environ.items() if not re.search(r"_URL$|^DATABASE|_HOST$|_URI$|_DSN$|PROD|LIVE|^NODE_ENV$|^APP_ENV$", k)}
        e.update(env or {})
        p = subprocess.run([sys.executable, me, *args], cwd=root, capture_output=True, text=True, env=e); out = p.stdout + p.stderr
        good = p.returncode == code and reason in out; res.append(good)
        print(f"SELF_TEST {'ok ' if good else 'FAIL'} {name}: exit {p.returncode} (want {code}, '{reason}')")
        good or print("  | " + out.strip().replace("\n", "\n  | "))
    D = "2026-10-20"
    case("stops from wrong cwd does not pass", 2, "NOT_RUN", "stops", "--account", "A-001", "--as-of", D)
    w("company/crm/accounts.csv", "account_id,name,domain,contact_email,email_opt_out,arr\nA-001,Northwind,northwind.io,ap@northwind.io,,1000\n"
      "A-002,Globex,globex.com,cfo@globex.com,,2000\nA-003,Initech,initech.com,bill@initech.com,,3000\nA-004,Umbrella,umbrella.co,ops@umbrella.co,,4000\n"
      "A-005,Hooli,hooli.com,gavin@hooli.com,yes,5000\nA-006,Vandelay,vandelay.com,art@vandelay.com,,6000\n")
    w("company/dnc.csv", "email,reason\nap@northwind.io,requested 2026-09-01\n")
    w("company/support/tickets.csv", 'id,account_id,severity,status,requester,subject,body\nT-1,A-004,sev3,open,ops@umbrella.co,"Overdue reminders","Our overdue reminders and collections emails say ""Payment due"" twice\nsince Monday"\n'
      "T-2,A-002,sev1,open,cfo@globex.com,Export down,All exports fail\nT-3,A-003,sev1,solved,bill@initech.com,Login,fixed\n")
    w("work/support-specialist/2026-10-01-triage.md", "Umbrella dispute about overdue collections reminders.\n")
    w("company/finance/ar.csv", "account_id,invoice,status,collections_status\nA-003,INV-9,overdue,escalated\nA-004,INV-7,paid,\nA-006,INV-5,overdue,\n")
    w("company/notes/legal.md", "# Holds\nGlobex: legal hold placed 2026-09-30 by counsel.\nGeneral: our product sends overdue reminders and handles collections.\n")
    os.makedirs(os.path.join(root, "work/account-manager"))
    w("work/account-manager/negotiation-holds.csv", "account_id,opened,reason,closed\nA-006,2026-10-01,renewal,\nA-004,2026-08-01,renewal,2026-09-01\n")
    case("ticket text and own outputs saying overdue/collections/dispute do not stop", 0, "REPLY=CLEAR", "stops", "--account", "Umbrella", "--as-of", D)
    case("DNC hit on an inbound reply is a ruling, not a silent block", 1, "REPLY=TRANSACTIONAL_QUESTION", "stops", "--account", "Northwind", "--as-of", D, "--transactional")
    case("DNC hit on outbound contact blocks", 1, "REPLY=BLOCKED", "stops", "--account", "Northwind", "--as-of", D)
    case("CRM opt-out column", 1, "OPT_OUT=HIT", "stops", "--account", "Hooli", "--as-of", D)
    case("collections escalation in a finance status column", 1, "STOP_HIT company/finance/ar.csv:2", "stops", "--account", "A-003", "--as-of", D)
    case("legal hold record naming the account", 1, "STOP_HIT company/notes/legal.md:2", "stops", "--account", "Globex", "--as-of", D)
    case("open negotiation hold", 1, "NEGOTIATION=HOLD", "stops", "--account", "Vandelay", "--as-of", D)
    case("overdue invoice status is review, not silence", 1, "REVIEW_HIT company/finance/ar.csv:4", "stops", "--account", "A-006", "--as-of", D)
    case("unknown account does not pass", 2, "NOT_RUN", "stops", "--account", "Nope", "--as-of", D)
    os.makedirs(os.path.join(root, "sw"))
    for acc, extra in (("A-004", []), ("A-001", ["--transactional"])):
        with open(os.path.join(root, "sw", acc + ".out.txt"), "w") as fh:
            subprocess.run([sys.executable, me, "stops", "--account", acc, "--as-of", D, *extra], cwd=root, stdout=fh)
    w("work/site-reliability-engineer/2026-10-20-status-export.md", "Status: Investigating\nAffected: CSV export\nSince: 2026-10-20 08:40 UTC\n")
    w("work/site-reliability-engineer/2026-10-02-status-login.md", "Status: Identified\nStatus: Resolved\n")
    w("docs/runbook.md", "What to do in an outage or degraded incident.\n")
    case("incidents: open SRE record and open sev1 ticket listed; resolved record and docs prose not", 0, "INCIDENTS_OPEN=2", "incidents", "--as-of", D)
    case("incidents: the open record is named with its affected component", 0, "INCIDENT_OPEN work/site-reliability-engineer/2026-10-20-status-export.md status=investigating", "incidents", "--as-of", D)
    w("d/q.md", 'They wrote "collections emails say "Payment due" twice since Monday" (company/support/tickets.csv:2) and "All exports fail" (company/support/tickets.csv#T-2).\n')
    case("quotes: CSV doubled quotes and embedded newline verify", 0, "X_QUOTES=2", "quotes", "d/q.md", "--min", "1")
    w("d/q2.md", 'They wrote "exports are broken forever" (company/support/tickets.csv:3).\n')
    case("quotes: fabricated quote refused", 1, "QUOTE_NOT_FOUND", "quotes", "d/q2.md")
    w("d/q3.md", 'They wrote "All exports fail" (company/support/tickets.csv:2).\n')
    case("quotes: right words, wrong record", 1, "QUOTE_WRONG_LOCATION", "quotes", "d/q3.md")
    w("company/community/discord-export.json", '{"messages":[{"id":"m9","author":"x","content":"the PDF total is off by a cent"}]}')
    w("d/q4.md", 'Member: "PDF total is off by a cent" (company/community/discord-export.json#m9).\n')
    case("quotes: Discord JSON by message id", 0, "QUOTE_OK", "quotes", "d/q4.md")
    w("d/q5.md", "No quotes here.\n")
    case("quotes: zero quotes with --min is refused", 1, "TOO_FEW_QUOTES", "quotes", "d/q5.md", "--min", "1")
    w("m/triage.out.txt", "TICKETS_IN=3\nSEV1=1\nX_ROWS=3\n")
    good = ("# T\n## Counts\n3 tickets, 1 at sev 1, see row 2 and ticket 4471.\n## Evidence Ledger\n| # | Claim | Class | Source | Owner |\n|---|---|---|---|---|\n"
            "| 1 | 3 tickets in | VERIFIED | [triage:TICKETS_IN] | support-specialist |\n| 2 | 1 sev-1 | VERIFIED | [triage:SEV1] | support-specialist |\n")
    w("d/n.md", good)
    case("numbers: honest doc passes", 0, "X_CITED_KEYS=2", "numbers", "d/n.md", "--out", "m/triage.out.txt")
    w("d/n2.md", good.replace("3 tickets, 1 at", "3 tickets, 7 at"))
    case("numbers: small numeral not in ledger is caught (no substring pass)", 1, "NOT_IN_LEDGER 7", "numbers", "d/n2.md", "--out", "m/triage.out.txt")
    w("d/n3.md", good.replace("| 2 | 1 sev-1 | VERIFIED | [triage:SEV1] | support-specialist |\n", ""))
    case("numbers: script key never cited", 1, "KEY_NOT_CITED triage:SEV1", "numbers", "d/n3.md", "--out", "m/triage.out.txt")
    tri = ("# Triage\n## Stop conditions first\nnone\n## Severity matrix used\nx\n## Counts by severity\nx\n## Clusters\nx\n## Work order\nx\n## Routing\nx\n"
           "## Assumptions Register\n| ID | A |\n|---|---|\n| A1 | x |\n## Evidence Ledger\n| # | Claim | Class | Source | Owner |\n|---|---|---|---|---|\n| 1 | x | VERIFIED | y | z |\n")
    w("d/tri.md", tri)
    case("doc: triage template passes", 0, "X_HEADINGS=8", "doc", "d/tri.md", "--kind", "triage")
    w("d/tri2.md", tri.replace("## Assumptions Register\n", "## Notes\n"))
    case("doc: triage without Assumptions Register refused", 1, "HEADING_MISSING_OR_OUT_OF_ORDER Assumptions Register", "doc", "d/tri2.md", "--kind", "triage")
    w("d/rep.md", "# Replies\n## Ticket T-1\n### What they asked\nx\n### Facts checked\nx\n### Reply\nHi {{first_name}}, on <date>\n## Evidence Ledger\n| # | C | Cl | S | O |\n|---|---|---|---|---|\n| 1 | a | b | c | d |\n")
    case("doc: reply missing Internal note refused", 1, "REPLY_SUBSECTION_COUNT Internal note", "doc", "d/rep.md", "--kind", "replies")
    case("doc: skeleton placeholder refused", 1, "PLACEHOLDER d/rep.md:8 <date>", "doc", "d/rep.md", "--kind", "replies")
    kb = ("# Payment due shows twice in reminders\n## Applies to\nweb\n## Symptoms\nReminder says Payment due twice. Contact ops@umbrella.co or Umbrella.\n## Resolution\n1. x\n"
          "## If this did not work\nx\n## KCS state\nNot validated; T-1\n## Evidence Ledger\n| # | C | Cl | S | O |\n|---|---|---|---|---|\n| 1 | ops@umbrella.co asked | VERIFIED | tickets.csv:2 | ss |\n")
    w("d/kb.md", kb)
    case("doc: kb with requester email refused", 1, "PII_IN_ARTICLE EMAIL", "doc", "d/kb.md", "--kind", "kb")
    case("doc: kb with customer name refused", 1, "CUSTOMER_NAME_IN_ARTICLE Umbrella", "doc", "d/kb.md", "--kind", "kb")
    w("d/kb2.md", kb.replace(" Contact ops@umbrella.co or Umbrella.", ""))
    case("doc: redacted kb passes (ledger may cite the ticket)", 0, "X_HEADINGS=6", "doc", "d/kb2.md", "--kind", "kb")
    w("d/ill.md", kb.replace(" Contact ops@umbrella.co or Umbrella.", " [ILLUSTRATIVE] Acme sees it."))
    case("doc: [ILLUSTRATIVE] in a deliverable refused", 1, "ILLUSTRATIVE_IN_DELIVERABLE", "doc", "d/ill.md", "--kind", "kb")
    pk = ("APPROVAL PACKET: reply to T-1\nTicket: T-1\nAccount id: A-004\nStop sweep: REPLY=CLEAR\nIncident check: INCIDENTS_OPEN=1, no match (export only)\n"
          "Action class: Communicate        Reversible: no\nExact content: Hi {{first_name}}, the duplicate line is fixed in Settings > Reminders.\n"
          "Merge fields: {{first_name}} <- tickets.csv requester_first_name (0 missing)\nAudience: ops@umbrella.co; DNC/opt-out check: stops exit 0\n"
          "Channel & timing: help desk reply, on approval\nClaims: none\nRisk: low\nApprover: support lead\nAfter approval the main session runs: post the reply on T-1\n")
    w("ap/2026-10-21-reply-T-1.md", pk)
    case("packets: valid reply packet passes", 0, "PACKETS_OK=1", "packets", "ap", "--sweeps", "sw")
    w("ap/2026-10-21-reply-T-9.md", pk.replace("A-004", "A-001").replace("ops@umbrella.co", "ap@northwind.io"))
    case("packets: DNC account without a transactional ruling refused", 1, "TRANSACTIONAL_NOT_RULED", "packets", "ap", "--sweeps", "sw")
    w("ap/2026-10-21-reply-T-9.md", pk.replace("A-004", "A-001").replace("ops@umbrella.co", "ap@northwind.io") + "Transactional ruling: ATTESTED legal-counsel human reviewer, work/legal-counsel/2026-10-21-dnc.md:4\n")
    case("packets: DNC account with an attested ruling passes", 0, "PACKETS_OK=2", "packets", "ap", "--sweeps", "sw")
    w("ap/2026-10-21-reply-T-8.md", pk.replace("Incident check: INCIDENTS_OPEN=1, no match (export only)", "Incident check: fine").replace("A-004", "A-002"))
    case("packets: unswept account refused", 1, "NO_SWEEP", "packets", "ap", "--sweeps", "sw")
    case("packets: unstated incident check refused", 1, "INCIDENT_CHECK_UNSTATED", "packets", "ap", "--sweeps", "sw")
    os.makedirs(os.path.join(root, "ap0"))
    case("packets: zero packets without --none refused", 1, "NO_PACKETS", "packets", "ap0", "--sweeps", "sw")
    case("packets: trends run with no packets passes with --none", 0, "PACKETS=0", "packets", "ap0", "--sweeps", "sw", "--none")
    w("mac.csv", "name,channel,text\nreset,sms,Hi {{first_name}} reset at Settings > Security. Reply STOP to opt out.\nlong,chat," + "x" * 40 + "\n")
    case("limits: channel with no stated limit is NOT_RUN", 2, "NOT_RUN", "limits", "mac.csv", "--limit", "sms=160")
    case("limits: unsized merge field refused", 1, "MERGE_FIELD_UNSIZED reset first_name", "limits", "mac.csv", "--limit", "sms=160", "--limit", "chat=1000")
    case("limits: over limit after expansion refused", 1, "OVER_LIMIT reset", "limits", "mac.csv", "--limit", "sms=70", "--limit", "chat=1000", "--fieldmax", "first_name=30")
    case("limits: within limit passes", 0, "X_MACROS=2", "limits", "mac.csv", "--limit", "sms=160", "--limit", "chat=1000", "--fieldmax", "first_name=30")
    case("env: production database refused", 1, "NON_LOCAL_TARGET DATABASE_URL", "env", env={"DATABASE_URL": "postgres://u:p@db.prod.example.com:5432/app"})
    case("env: live payment key refused", 1, "LIVE_PAYMENT_KEY", "env", env={"STRIPE_SECRET": "sk_live_abc"})
    case("env: local database passes", 0, "X_URL_VARS=1", "env", env={"DATABASE_URL": "postgres://u:p@localhost:5432/app"})
    w("r/ok1.txt", "# tests 3\nREPRO_RAN=1\nOBSERVED send_count=2\n"); w("r/ok2.txt", "# tests 3\nREPRO_RAN=1\nOBSERVED send_count=2\n")
    w("r/h1.txt", "# tests 3\nREPRO_RAN=1\nOBSERVED send_count=1\n"); w("r/nt.txt", "No tests found, exiting with code 1\n")
    w("r/db.txt", "Error: P1001: Can't reach database server at localhost:5432\n"); w("r/nr.txt", "# tests 3\nOBSERVED send_count=2\n")
    RX = ["--broken", r"send_count=2\b", "--healthy", r"send_count=1\b", "--ran", r"^REPRO_RAN=1"]
    case("repro: same observable twice is REPRODUCED", 0, "STATUS=REPRODUCED", "repro", "r/ok1.txt", "r/ok2.txt", *RX)
    case("repro: no tests matched is a harness failure, not a repro", 2, "HARNESS_FAILURE", "repro", "r/nt.txt", "r/nt.txt", *RX)
    case("repro: database down is a harness failure", 2, "HARNESS_FAILURE", "repro", "r/db.txt", "r/db.txt", *RX)
    case("repro: no proof the code ran", 2, "lacks the --ran proof", "repro", "r/nr.txt", "r/nr.txt", *RX)
    case("repro: 1 of 2 is not settled", 1, "FLAKY_UNSETTLED", "repro", "r/ok1.txt", "r/h1.txt", *RX)
    case("repro: healthy twice is NOT_REPRODUCED", 0, "STATUS=NOT_REPRODUCED", "repro", "r/h1.txt", "r/h1.txt", *RX)
    case("noise: 6 vs 4 is within noise", 0, "VERDICT=WITHIN_NOISE", "noise", "6", "4", "--k", "1")
    case("noise: 31 vs 12 is notable for one category tested", 0, "VERDICT=NOTABLE", "noise", "31", "12", "--k", "1")
    case("noise: 31 vs 12 is within noise once 20 categories are tested", 0, "VERDICT=WITHIN_NOISE", "noise", "31", "12", "--k", "20")
    case("noise: 40 vs 12 over 20 categories is notable", 0, "VERDICT=NOTABLE", "noise", "40", "12", "--k", "20")
    case("noise: 40 vs 12 with exposure 300 vs 100 accounts is within noise", 0, "VERDICT=WITHIN_NOISE", "noise", "40", "12", "--exposure", "300", "100", "--k", "20")
    case("noise: missing --k is NOT_RUN", 2, "NOT_RUN", "noise", "31", "12")
    w("app/src/totals.js", "export function total(xs) {\n  const sum = xs.reduce((a, b) => a + b, 0);\n  return Math.round(sum * 100) / 100;\n}\n")
    w("d/l1.md", "Cause (OPINION): `app/src/totals.js:3` `return Math.round(sum * 100) / 100;` rounds after summing; also totals.js:2.\n")
    case("lines: real citation with matching code passes", 0, "X_CITATIONS=2", "lines", "d/l1.md", "--min", "1")
    w("d/l2.md", "Cause: `app/src/totals.js:108` drops the cent.\n")
    case("lines: line typed from memory past the end of the file refused", 1, "LINE_OUT_OF_RANGE", "lines", "d/l2.md")
    w("d/l3.md", "Cause: `app/src/totals.js:2` `return Math.round(sum * 100) / 100;`\n")
    case("lines: right code, wrong line refused", 1, "CODE_NOT_AT_LINE", "lines", "d/l3.md")
    w("d/l4.md", "Cause: csvExport.js:66 formats the total.\n")
    case("lines: cited file that does not exist refused", 1, "CITED_FILE_MISSING", "lines", "d/l4.md")
    case("lines: no citations with --min 1 refused", 1, "TOO_FEW_CITATIONS", "lines", "d/q5.md", "--min", "1")
    w("inv/u.csv", "date,n\n2026-01-01,1\n2026-05-01,2\n")
    case("inventory: stale input flagged", 0, "STALE", "inventory", "--as-of", D, "inv")
    case("inventory of nothing does not pass", 2, "NOT_RUN", "inventory", "--as-of", D, "nothing-here")
    shutil.rmtree(os.path.join(root, "work/site-reliability-engineer")); os.remove(os.path.join(root, "company/support/tickets.csv"))
    case("incidents: no record at all is NOT_RUN", 2, "NOT_RUN", "incidents", "--as-of", D)
    shutil.rmtree(root, ignore_errors=True)
    kv(SELF_TEST_CASES=len(res), SELF_TEST_FAILED=res.count(False))
    return 0 if res and all(res) else 1

def main(a):
    if not a: print(__doc__); return 2
    if a[0] == "--self-test": return self_test()
    f = {"inventory": c_inventory, "stops": c_stops, "incidents": c_incidents, "quotes": c_quotes, "numbers": c_numbers, "doc": c_doc,
         "packets": c_packets, "limits": c_limits, "env": c_env, "repro": c_repro, "noise": c_noise, "lines": c_lines}.get(a[0])
    if not f: print(f"NOT_RUN unknown subcommand {a[0]}"); return 2
    try: f(a)
    except NotRun as e: print("NOT_RUN", e); return 2
    return 1 if BAD else 0

if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
