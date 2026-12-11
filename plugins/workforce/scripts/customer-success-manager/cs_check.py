#!/usr/bin/env python3
"""cs_check.py - the customer-success-manager's gates. Standard library only; imports no network module.

Ships with the workforce plugin (scripts/customer-success-manager/). The employee runs it and never
edits, wraps or re-implements it; its sha256 is pinned in agents/customer-success-manager.md.
Run every subcommand from the repo root.

Exit: 0 = pass. 1 = refused (a BAD line names each reason). 2 = NOT_RUN: the check could not be
evaluated (missing file, wrong cwd, unknown account, zero rows). 2 is never a pass.

  inventory --as-of D PATH...          rows, first/last date, days old, STALE (>90 days) per data file
  sweep --account KEY --as-of D [--cleared FILE]
        stop conditions for one account, by EVERY identifier in its CRM row (id, name, domain, contact
        emails) and by file paths that name it; DNC by every identifier; CRM opt-out/consent columns;
        negotiation hold from work/account-manager/ (missing dir = UNKNOWN = blocked).
        OUTREACH=CLEAR only when everything evaluated and nothing hit. --cleared lines are
        "path:line<TAB>reason"; DNC, opt-out and UNKNOWN can never be cleared.
  health HEALTH.csv --green G --yellow Y [--scope IDS.txt]
        recomputes total and band per row from <input>_pts columns; missing input = 0 points;
        more than half missing = Unscored; prints counts and ARR by band.
  backtest FILE.csv [--flag Red,Yellow]  columns account_id,band_at_lead,outcome
        (outcome churned|contracted|renewed|expanded): recall, precision, FPR, base rate, lift.
  numbers DOC --out A.out.txt[,B.out.txt]
        every numeral outside the ledger/register is in an Evidence Ledger claim; every ledger
        citation [script:KEY] matches the script's printed value; every non-X_ key is cited.
  table DOC --section TEXT [--min 1] [--nonempty COL] [--date COL] [--before YYYY-MM-DD]
  placeholders FILE...                 [TK]/TBD/TODO/N/A/lorem/<skeleton> in deliverables
  packets DIR --sweeps DIR [--since D] [--none]  spec 6.2 fields, placeholders, [ILLUSTRATIVE]/Acme,
                                       stopped or unswept accounts, cleared hits disclosed
  --self-test                          planted defects; exit 0 only if each is refused for its
                                       named reason and each honest case passes
"""
import csv, datetime as dt, glob, io, os, re, shutil, subprocess, sys, tempfile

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
def pct(n, d): return "NOT_MEASURED" if not d else f"{100.0 * n / d:.1f}"

DATE = re.compile(r"\b(20\d\d|19\d\d)-(0[1-9]|1[0-2])(?:-([0-3]\d))?\b")
MISSING = {"", "not_measured", "not measured", "unknown", "unverified"}
STOP = re.compile(r"unpaid|overdue|past.?due|collections?\b|dunning|escalat|dispute|legal.?hold|litigat|negotiat|chargeback|"
                  r"do.?not.?contact|opt.?out|unsubscri|sev(erity)?.?1\b|\bp1\b|incident|outage|breach", re.I)
OPTCOL = re.compile(r"opt.?out|unsubscri|do.?not.?(contact|email|call)|\bdnc\b|consent")
FREEMAIL = {"gmail.com", "outlook.com", "hotmail.com", "yahoo.com", "icloud.com", "proton.me", "protonmail.com"}
TEXT_EXT = (".csv", ".tsv", ".md", ".txt", ".json", ".jsonl", ".log", ".yaml", ".yml")
PH = re.compile(r"\[(TK|TBD|INSERT|TODO)\]|lorem ipsum|(?<![A-Za-z0-9])(TBD|TODO|N/A)(?![A-Za-z0-9])|<[a-z][a-z0-9 _/|-]{0,40}>", re.I)

def c_inventory(a):
    asof = dt.date.fromisoformat(opt(a, "--as-of") or nr("--as-of required"))
    paths = [x for x in a[1:] if not x.startswith("--") and x != opt(a, "--as-of")]
    files, miss, stale = [], 0, 0
    for p in paths:
        if os.path.isdir(p): files += sorted(f for f in glob.glob(os.path.join(p, "**", "*"), recursive=True) if f.endswith(TEXT_EXT))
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
def _ok(y, m, d):
    try: dt.date(int(y), int(m), int(d or 1)); return True
    except ValueError: return False

def idents(row, contacts):
    ids, emails = set(), set()
    for k, v in row.items():
        if not v: continue
        if re.search(r"(^|_)id$|account.?id|^name$|account.?name|company|domain|website|url", k):
            v = v.lower().strip()
            if re.search(r"domain|website|url", k): v = re.sub(r"^https?://|^www\.|/.*$", "", v)
            ids.add(v)
        emails |= {e.lower() for e in re.findall(r"[\w.+-]+@[\w-]+(?:\.[\w-]+)+", v)}
    for c in contacts: emails |= {e.lower() for e in re.findall(r"[\w.+-]+@[\w-]+(?:\.[\w-]+)+", " ".join(c.values()))}
    doms = {e.split("@")[1] for e in emails} - FREEMAIL
    return ids | emails | doms, emails
def slugs(ids): return {s for i in ids if "@" not in i for s in (re.sub(r"[^a-z0-9]+", "-", i).strip("-"), re.sub(r"[^a-z0-9]+", "_", i).strip("_")) if len(s) >= 4}
def matcher(ids):
    free = [i for i in ids if len(i) >= 4 and not i.isdigit()]
    rx = re.compile("|".join(r"(?<![\w@.-])" + re.escape(i) + r"(?![\w-])" for i in sorted(free, key=len, reverse=True)), re.I) if free else None
    return lambda cells, line: any(c.strip().lower() in ids for c in cells) or bool(rx and rx.search(line))

def c_sweep(a):
    key = (opt(a, "--account") or nr("--account required")).lower().strip(); opt(a, "--as-of") or nr("--as-of required")
    h, acc = rows("company/crm/accounts.csv")
    hit = [r for r in acc if key in {v.lower() for k, v in r.items() if re.search(r"id$|name|domain|website|company", k)}]
    if len(hit) != 1: nr(f"account '{key}' matched {len(hit)} CRM rows (need exactly 1)")
    row = hit[0]; aid = next((v for k, v in row.items() if re.search(r"(^|_)id$|account.?id", k) and v), key)
    contacts = []
    if os.path.isfile("company/crm/contacts.csv"):
        _, cs = rows("company/crm/contacts.csv"); contacts = [c for c in cs if any(v.lower() in {aid.lower(), key} for v in c.values() if v)]
    ids, emails = idents(row, contacts); m = matcher(ids); sl = slugs(ids)
    kv(ACCOUNT_ID=aid); [print(f"ID={i}") for i in sorted(ids)]
    cleared = {}
    if opt(a, "--cleared"):
        for l in rd(opt(a, "--cleared")).splitlines():
            if l.strip(): p, _, why = l.partition("\t"); cleared[p.strip()] = why.strip() or nr(f"cleared {p} has no reason")
    dnc = "UNKNOWN"
    if os.path.isfile("company/dnc.csv"):
        _, d = rows("company/dnc.csv"); dh = [r for r in d if m(list(r.values()), " ".join(r.values()))]
        dnc = "HIT" if dh else "CLEAR"; [print("DNC_HIT", " | ".join(r.values())) for r in dh]
    oo = "CLEAR"
    for r in [row] + contacts:
        for k, v in r.items():
            if OPTCOL.search(k):
                val = v.lower().strip(); neg = "consent" in k
                if (neg and val in {"no", "n", "false", "0", "withdrawn"}) or (not neg and val in {"yes", "y", "true", "1", "x", "opted out", "opt-out", "unsubscribed"}):
                    oo = "HIT"; print(f"OPT_OUT_HIT {k}={v}")
    neg = "UNKNOWN" if not os.path.isdir("work/account-manager") else "CLEAR"
    stop = review = nclr = scanned = 0
    for base in ("company", "logs", "work"):
        for f in sorted(glob.glob(os.path.join(base, "**", "*"), recursive=True)):
            if not f.endswith(TEXT_EXT) or f.replace(os.sep, "/") in ("company/dnc.csv",) or f.startswith(os.path.join("work", "customer-success-manager")): continue
            scanned += 1; t = rd(f); lines = t.splitlines(); named = any(s in f.lower() for s in sl)
            iscsv = f.endswith((".csv", ".tsv")); mentions = named or m([], t)
            if not mentions: continue
            for i, l in enumerate(lines, 1):
                if not STOP.search(l) or (iscsv and i == 1): continue
                cells = next(csv.reader([l])) if iscsv else []
                kind = "LINE" if m(cells, l) else "PATH" if named else None if iscsv else "FILE"
                if not kind: continue
                ref = f"{f}:{i}"
                if ref in cleared: print(f"CLEARED {ref} {cleared[ref]}"); nclr += 1; continue
                if f.startswith(os.path.join("work", "account-manager")) and re.search(r"negotiat", l, re.I): neg = "HOLD"
                stop += kind != "FILE"; review += kind == "FILE"
                print(f"{'STOP' if kind != 'FILE' else 'REVIEW'}_HIT {ref} {kind} {l.strip()[:160]}")
    if not scanned: nr("zero files scanned under company/ logs/ work/: wrong cwd")
    ok = dnc == "CLEAR" and oo == "CLEAR" and neg == "CLEAR" and not stop and not review
    kv(FILES_SCANNED=scanned, DNC=dnc, OPT_OUT=oo, NEGOTIATION=neg, STOP_HITS=stop, REVIEW_HITS=review, CLEARED_HITS=nclr,
       OUTREACH=("CLEAR_WITH_CLEARANCES" if nclr else "CLEAR") if ok else "BLOCKED")
    if not ok: bad("OUTREACH_BLOCKED", f"dnc={dnc} opt_out={oo} negotiation={neg} stop={stop} review={review}")

def c_health(a):
    h, rs = rows(a[1]); g, y = float(opt(a, "--green") or nr("--green required")), float(opt(a, "--yellow") or nr("--yellow required"))
    need = {"account_id", "total", "band", "arr", "stop_flag"} - set(h)
    if need: nr(f"health.csv missing columns {sorted(need)}")
    ins = [c[:-4] for c in h if c.endswith("_pts")]
    if not ins or not rs: nr("no <input>_pts columns or zero rows")
    for i in ins:
        for s in ("_raw", "_src"): f"{i}{s}" in h or nr(f"missing column {i}{s}")
    seen, cnt, arr = set(), {}, {}
    for r in rs:
        a_ = r["account_id"]; a_ in seen and bad("DUPLICATE_ACCOUNT", a_); seen.add(a_)
        miss = [i for i in ins if r[f"{i}_raw"].lower() in MISSING]; tot = 0.0
        for i in ins:
            p = r[f"{i}_pts"]
            if i in miss:
                p.strip() not in ("", "0", "0.0") and bad("POINTS_FOR_MISSING_INPUT", a_, i)
            else:
                r[f"{i}_src"] or bad("NO_SOURCE", a_, i)
                try: tot += float(p)
                except ValueError: bad("NON_NUMERIC_POINTS", a_, i, p)
        band = "Unscored" if len(miss) * 2 > len(ins) else "Green" if tot >= g else "Yellow" if tot >= y else "Red"
        try: abs(float(r["total"]) - tot) < 1e-6 or bad("TOTAL_MISMATCH", a_, r["total"], tot)
        except ValueError: bad("NON_NUMERIC_TOTAL", a_)
        r["band"].lower() != band.lower() and bad("BAND_MISMATCH", a_, r["band"], band)
        cnt[band] = cnt.get(band, 0) + 1
        try: arr[band] = arr.get(band, 0) + float(r["arr"] or "x")
        except ValueError: bad("NO_ARR", a_)
    if opt(a, "--scope"):
        sc = {l.strip() for l in rd(opt(a, "--scope")).splitlines() if l.strip()}
        [bad("NOT_IN_HEALTH", s) for s in sorted(sc - seen)]; [bad("OUT_OF_SCOPE_ROW", s) for s in sorted(seen - sc)]
    kv(ACCOUNTS_IN_SCOPE=len(rs), ACCOUNTS_SCORED=len(rs) - cnt.get("Unscored", 0), ACCOUNTS_UNSCORED=cnt.get("Unscored", 0),
       STOP_COUNT=sum(r["stop_flag"].lower() in {"1", "yes", "true", "y"} for r in rs))
    for b in ("Red", "Yellow", "Green", "Unscored"): print(f"ACCOUNTS_{b.upper()}={cnt.get(b, 0)}"); print(f"ARR_{b.upper()}={round(arr.get(b, 0))}")

def c_backtest(a):
    h, rs = rows(a[1]); {"account_id", "band_at_lead", "outcome"} <= set(h) or nr("need account_id,band_at_lead,outcome")
    flag = {x.strip().lower() for x in (opt(a, "--flag") or "Red,Yellow").split(",")}
    rs = [r for r in rs if r["band_at_lead"].lower() != "unscored"]
    if not rs: nr("zero scored rows")
    pos = lambda r: r["outcome"].lower() in {"churned", "contracted"}
    for r in rs: r["outcome"].lower() in {"churned", "contracted", "renewed", "expanded"} or nr(f"unknown outcome {r['outcome']}")
    P = sum(map(pos, rs)); F = [r for r in rs if r["band_at_lead"].lower() in flag]; TP = sum(map(pos, F)); N = len(rs) - P
    prec = TP / len(F) if F else 0; base = P / len(rs); lift = prec / base if base and F else 0
    kv(BACKTEST_N=len(rs), BACKTEST_POSITIVES=P, BASE_RATE_PCT=pct(P, len(rs)), FLAGGED_PCT=pct(len(F), len(rs)), RECALL_PCT=pct(TP, P),
       PRECISION_PCT=pct(TP, len(F)), FALSE_POSITIVE_RATE_PCT=pct(len(F) - TP, N), LIFT=f"{lift:.2f}",
       BACKTEST_VERDICT="UNVERIFIED" if P < 5 else "NO_SIGNAL" if lift <= 1.0 else "SIGNAL")

NUM = re.compile(r"(?<![\w.#/:@$-])[-+]?\$?(\d{1,3}(?:,\d{3})+|\d+)(\.\d+)?(%|[kKmM]\b)?(?![\w/]|\.\d|-\d)")
EXEMPT = [r"`[^`\n]*`", r"\]\([^)]*\)", r"https?://\S+", r"\b\d{4}-\d\d(?:-\d\d)?\b", r"\b[\w./-]+\.\w+:\d+(?:-\d+)?\b",
          r"\b(?:19|20)\d\d\b", r"(?i)\b(?:Q[1-4]|H[12]|FY\d\d|slide|step|section|row|rows|line|lines|rung|play|tier|item|criterion|rule)\s*\d+(?:\.\d+)*(?:-\d+)?\b",
          r"(?i)\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.? \d{1,2}\b", r"(?m)^\s*(?:#+\s*)?\d+[.)]\s", r"(?m)^\|\s*\d+\s*\|",
          r"(?<![\w-])sev(?:erity)?-?\d\b", r"\[[\w.-]+:[A-Z][A-Z0-9_]*\]"]
def nums(s):
    for p in EXEMPT: s = re.sub(p, " ", s)
    return [(abs(float(a.replace(",", "") + (b or ""))), (c or "").lower()) for a, b, c in NUM.findall(s)]
def table(sec):
    out = []
    for l in sec.splitlines():
        if l.strip().startswith("|") and not re.fullmatch(r"[\s|:-]+", l.strip()): out.append([c.strip() for c in l.strip().strip("|").split("|")])
    return out
def c_numbers(a):
    doc = rd(a[1]); outs = [o for o in (opt(a, "--out") or "").split(",") if o]
    parts = re.split(r"(?m)^## ", doc); led = next((p for p in parts if p.lower().startswith("evidence ledger")), None)
    if led is None: bad("NO_LEDGER", "no `## Evidence Ledger` section"); led = ""
    body = nums("\n".join(p for p in parts if not re.match(r"(?i)(evidence ledger|assumptions register)", p)))
    R = [r for r in table(led)[1:] if len(r) >= 4]
    lnum = {n for r in R for n in nums(r[1])}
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
    for (s, k) in sorted(vals):
        k.startswith("X_") or k == "ID" or (s, k) in cited or bad("KEY_NOT_CITED", f"{s}:{k}")
    kv(X_BODY_NUMERALS=len(body), X_LEDGER_ROWS=len(R), X_SCRIPT_KEYS=len(vals), X_CITED_KEYS=len(cited))
    body and not R and bad("EMPTY_LEDGER")

def c_table(a):
    doc = rd(a[1]); want = (opt(a, "--section") or nr("--section required")).lower()
    secs = [p for p in re.split(r"(?m)^## ", doc)[1:] if p.splitlines()[0].lower().startswith(want)]
    if len(secs) != 1: nr(f"section '{want}' found {len(secs)} times")
    t = table(secs[0])
    if not t: bad("NO_TABLE", want); kv(X_ROWS=0); return
    hd = [c.lower() for c in t[0]]; data = t[1:]; mn = int(opt(a, "--min", "1"))
    len(data) < mn and bad("TOO_FEW_ROWS", f"{len(data)} < {mn}")
    def col(name):
        ix = [i for i, c in enumerate(hd) if c.startswith(name.lower())]
        return ix[0] if len(ix) == 1 else nr(f"column '{name}' matched {len(ix)} headers in {hd}")
    if opt(a, "--nonempty"):
        i = col(opt(a, "--nonempty"))
        for r in data: (len(r) > i and r[i] and not PH.search(r[i])) or bad("EMPTY_CELL", opt(a, "--nonempty"), " | ".join(r)[:80])
    if opt(a, "--date"):
        i = col(opt(a, "--date")); lim = opt(a, "--before")
        for r in data:
            d = DATE.search(r[i] if len(r) > i else "")
            if not d or not d.group(3): bad("NO_DATE", " | ".join(r)[:80])
            elif lim and d.group(0) >= lim: bad("NOT_BEFORE", d.group(0), lim)
    kv(X_ROWS=len(data))

def c_placeholders(a):
    fs = [f for f in a[1:] if not f.startswith("--")]
    if not fs: nr("no files given")
    for f in fs:
        for i, l in enumerate(rd(f).splitlines(), 1):
            for mm in PH.finditer(l): bad("PLACEHOLDER", f"{f}:{i}", mm.group(0))
    kv(X_FILES_CHECKED=len(fs))

NEED = ["APPROVAL PACKET:", "Account id:", "Stop sweep:", "Action class:", "Reversible:", "Exact content:", "Merge fields:", "Audience:",
        "DNC/opt-out check:", "Channel & timing:", "Claims:", "Risk:", "Approver:", "After approval the main session runs:"]
INLINE = {"Reversible:", "DNC/opt-out check:"}  # spec 6.2 puts these on the Action class / Audience line
def c_packets(a):
    d, sw = a[1], opt(a, "--sweeps") or nr("--sweeps required")
    if not os.path.isdir(d) and "--none" not in a: nr(f"no directory {d}")
    ps = sorted(glob.glob(os.path.join(d, "*.md"))) if os.path.isdir(d) else []
    if opt(a, "--since"): ps = [f for f in ps if os.path.basename(f)[:10] >= opt(a, "--since")]
    if "--none" in a: ps and bad("PACKETS_PRESENT_WITH_NONE", len(ps)); kv(PACKETS=len(ps)); return
    ps or bad("NO_PACKETS", "pass --none only when this run proposes no outward action")
    S = {}
    for f in glob.glob(os.path.join(sw, "*.out.txt")):
        t = rd(f); i = re.search(r"(?m)^ACCOUNT_ID=(.+)$", t); o = re.search(r"(?m)^OUTREACH=(\S+)$", t)
        if i: S[i.group(1).strip().lower()] = (o.group(1) if o else "NOT_RUN", set(re.findall(r"(?m)^ID=(.+)$", t)), re.findall(r"(?m)^CLEARED (\S+)", t))
    blocked = {x for st, ids, _ in S.values() if not st.startswith("CLEAR") for x in ids if len(x) >= 4 and not x.isdigit()}
    real_acme = any(os.path.isfile(p) and re.search(r"\bAcme\b", rd(p)) for p in ("company/company.md", "company/crm/accounts.csv"))
    print(f"X_ACME_CHECK={'SKIPPED_REAL_NAME' if real_acme else 'ON'}"); ok = 0
    for f in ps:
        t = rd(f); n0 = len(BAD)
        [bad("FIELD_MISSING", f, k) for k in NEED if not re.search(("" if k in INLINE else r"(?m)^") + re.escape(k) + r"[ \t]*\S", t)]
        mf = re.search(r"(?m)^Merge fields:(.*)$", t); decl = set(re.findall(r"\{\{\s*\w+\s*\}\}", mf.group(1))) if mf else set()
        for i, l in enumerate(t.splitlines(), 1):
            for mm in PH.finditer(l): bad("PLACEHOLDER", f"{f}:{i}", mm.group(0))
            for mm in re.finditer(r"\{\{\s*\w+\s*\}\}", l): mm.group(0) in decl or bad("UNDECLARED_MERGE_FIELD", f"{f}:{i}", mm.group(0))
            "[ILLUSTRATIVE]" in l.upper() and bad("ILLUSTRATIVE_IN_PACKET", f"{f}:{i}")
            not real_acme and re.search(r"\bAcme\b", l) and bad("ACME_IN_PACKET", f"{f}:{i}")
            for x in blocked:
                re.search(r"(?<![\w@.-])" + re.escape(x) + r"(?![\w-])", l, re.I) and bad("NAMES_STOPPED_ACCOUNT", f"{f}:{i}", x)
        ai = re.search(r"(?m)^Account id:(.*)$", t)
        for acc in [x.strip().lower() for x in (ai.group(1) if ai else "").split(",") if x.strip()]:
            st = S.get(acc)
            if not st: bad("NO_SWEEP", f, acc)
            elif not st[0].startswith("CLEAR"): bad("ACCOUNT_STOPPED", f, acc, st[0])
            else: [bad("CLEARANCE_NOT_DISCLOSED", f, c) for c in st[2] if c not in t]
        ok += len(BAD) == n0
    kv(PACKETS=len(ps), PACKETS_OK=ok)

def self_test():
    me, root, res = os.path.abspath(__file__), tempfile.mkdtemp(), []
    def w(p, s):
        p = os.path.join(root, p); os.makedirs(os.path.dirname(p), exist_ok=True); open(p, "w", encoding="utf-8").write(s)
    def run(*args):
        p = subprocess.run([sys.executable, me, *args], cwd=root, capture_output=True, text=True); return p.returncode, p.stdout + p.stderr
    def case(name, code, reason, *args):
        c, out = run(*args); good = c == code and (reason in out); res.append(good)
        print(f"SELF_TEST {'ok ' if good else 'FAIL'} {name}: exit {c} (want {code}, '{reason}')")
        good or print("  | " + out.strip().replace("\n", "\n  | "))
    case("sweep from wrong cwd does not pass", 2, "NOT_RUN", "sweep", "--account", "A-001", "--as-of", "2026-10-20")
    w("company/crm/accounts.csv", "account_id,name,domain,contact_email,email_opt_out,arr\nA-001,Northwind,northwind.io,ap@northwind.io,,1000\n"
      "A-002,Globex,globex.com,cfo@globex.com,,2000\nA-003,Initech,initech.com,bill@initech.com,,3000\nA-004,Umbrella,umbrella.co,ops@umbrella.co,no,4000\n"
      "A-005,Hooli,hooli.com,gavin@hooli.com,yes,5000\n")
    w("company/dnc.csv", "email,reason\nap@northwind.io,requested 2026-09-01\n")
    w("company/support/tickets.csv", "id,account_id,severity,status,subject\nT-9,A-002,sev1,open,export down\nT-10,A-004,sev3,open,question\n")
    w("company/notes/initech.md", "# Notes\nCall went fine.\nThird invoice now overdue by 45 days.\n")
    w("company/notes/team.md", "Umbrella renewal call booked.\nGeneral reminder: chase overdue invoices.\n")
    case("DNC hit by contact email only", 1, "DNC=HIT", "sweep", "--account", "Northwind", "--as-of", "2026-10-20")
    case("sev1 keyed by account_id only", 1, "STOP_HIT company/support/tickets.csv:2 LINE", "sweep", "--account", "A-002", "--as-of", "2026-10-20")
    case("overdue in notes file named for account", 1, "STOP_HIT company/notes/initech.md:3 PATH", "sweep", "--account", "Initech", "--as-of", "2026-10-20")
    case("missing work/account-manager is UNKNOWN", 1, "NEGOTIATION=UNKNOWN", "sweep", "--account", "A-004", "--as-of", "2026-10-20")
    w("work/account-manager/2026-10-01-book.md", "Globex: renewal negotiation hold until 2026-11-01.\n")
    case("keyword elsewhere in a file mentioning account", 1, "REVIEW_HIT company/notes/team.md:2", "sweep", "--account", "A-004", "--as-of", "2026-10-20")
    w("cleared.txt", "company/notes/team.md:2\tgeneric reminder, not about Umbrella\n")
    case("CRM opt-out column", 1, "OPT_OUT=HIT", "sweep", "--account", "Hooli", "--as-of", "2026-10-20")
    case("negotiation hold in account-manager work", 1, "NEGOTIATION=HOLD", "sweep", "--account", "Globex", "--as-of", "2026-10-20")
    case("unknown account does not pass", 2, "NOT_RUN", "sweep", "--account", "Nope", "--as-of", "2026-10-20")
    os.makedirs(os.path.join(root, "sw"), exist_ok=True)
    for acc in ("A-004", "A-002"):
        with open(os.path.join(root, "sw", acc + ".out.txt"), "w") as fh:
            subprocess.run([sys.executable, me, "sweep", "--account", acc, "--as-of", "2026-10-20", "--cleared", "cleared.txt"], cwd=root, stdout=fh)
    case("clean account clears with disclosed clearance", 0, "OUTREACH=CLEAR_WITH_CLEARANCES", "sweep", "--account", "A-004", "--as-of", "2026-10-20", "--cleared", "cleared.txt")
    pk = ("APPROVAL PACKET: QBR invite\nAccount id: A-004\nStop sweep: CLEAR_WITH_CLEARANCES; cleared company/notes/team.md:2 (generic reminder)\n"
          "Action class: Communicate        Reversible: no\nExact content: Hi {{first_name}}, shall we review Q3 on 2026-11-04?\n"
          "Merge fields: {{first_name}} <- accounts.csv contact_first_name (0 missing)\nAudience: ops@umbrella.co; DNC/opt-out check: sweep exit 0\n"
          "Channel & timing: email, 2026-10-22 09:00 Europe/London\nClaims: none\nRisk: low\nApprover: head-of-customer\n"
          "After approval the main session runs: send from the CSM mailbox\n")
    w("ap/2026-10-21-a-004-qbr.md", pk)
    case("valid packet passes", 0, "PACKETS_OK=1", "packets", "ap", "--sweeps", "sw")
    w("ap/2026-10-21-a-002-save.md", pk.replace("A-004", "A-002").replace("ops@umbrella.co", "cfo@globex.com"))
    case("packet for stopped account", 1, "ACCOUNT_STOPPED", "packets", "ap", "--sweeps", "sw")
    os.remove(os.path.join(root, "ap/2026-10-21-a-002-save.md"))
    w("ap/2026-10-21-x.md", pk.replace("Q3", "Q3 <date> like Acme").replace("Stop sweep:", "Stop sweep: Globex also"))
    case("placeholder in packet", 1, "PLACEHOLDER", "packets", "ap", "--sweeps", "sw")
    case("Acme in packet", 1, "ACME_IN_PACKET", "packets", "ap", "--sweeps", "sw")
    case("packet names a stopped account", 1, "NAMES_STOPPED_ACCOUNT", "packets", "ap", "--sweeps", "sw")
    w("ap/2026-10-21-x.md", pk.replace("Merge fields:", "Merge:").replace("Reversible: no", "Reversible:").replace("cleared company/notes/team.md:2", "cleared"))
    case("missing packet field", 1, "FIELD_MISSING", "packets", "ap", "--sweeps", "sw")
    case("cleared hit not disclosed", 1, "CLEARANCE_NOT_DISCLOSED", "packets", "ap", "--sweeps", "sw")
    os.remove(os.path.join(root, "ap/2026-10-21-x.md")); os.makedirs(os.path.join(root, "ap0"))
    case("zero packets without --none", 1, "NO_PACKETS", "packets", "ap0", "--sweeps", "sw")
    case("--since filters older packets out, zero left", 1, "NO_PACKETS", "packets", "ap", "--sweeps", "sw", "--since", "2026-10-22")
    w("m/health.out.txt", "ACCOUNTS_RED=2\nARR_RED=4200\nQ1_ACTIVE=NOT_MEASURED\nX_ROWS=9\n")
    good = ("# R\n## Headline\nRed: 2 accounts, 4,200 ARR. Q1 is NOT MEASURED. Breadth 76% (61 of 80) on 2026-10-01, see Slide 3.\n"
            "## Evidence Ledger\n| # | Claim | Class | Source | Owner |\n|---|---|---|---|---|\n| 1 | 2 Red accounts | VERIFIED | [health:ACCOUNTS_RED] | csm |\n"
            "| 2 | Red ARR 4,200 | VERIFIED | [health:ARR_RED] | csm |\n| 3 | Q1 active NOT MEASURED | VERIFIED | [health:Q1_ACTIVE] | csm |\n"
            "| 4 | Breadth 76%, 61 of 80 | VERIFIED | usage.csv rows 2-9 | csm |\n")
    w("d/good.md", good)
    case("numbers: honest doc passes", 0, "X_CITED_KEYS=3", "numbers", "d/good.md", "--out", "m/health.out.txt")
    w("d/typed.md", good.replace("Breadth 76%", "Breadth 77%", 1))
    case("numbers: hand-typed numeral not in ledger", 1, "NOT_IN_LEDGER 77%", "numbers", "d/typed.md", "--out", "m/health.out.txt")
    w("d/wrong.md", good.replace("Red ARR 4,200", "Red ARR 4,300").replace("4,200 ARR", "4,300 ARR"))
    case("numbers: ledger value differs from script", 1, "VALUE_NOT_IN_CLAIM", "numbers", "d/wrong.md", "--out", "m/health.out.txt")
    w("d/uncited.md", good.replace("| 3 | Q1 active NOT MEASURED | VERIFIED | [health:Q1_ACTIVE] | csm |\n", ""))
    case("numbers: script key never cited", 1, "KEY_NOT_CITED health:Q1_ACTIVE", "numbers", "d/uncited.md", "--out", "m/health.out.txt")
    w("d/plays0.md", "## Plays\n| action | owner | due date | signal |\n|---|---|---|---|\n## Next\n")
    case("plays table with header only", 1, "TOO_FEW_ROWS", "table", "d/plays0.md", "--section", "Plays", "--min", "1", "--date", "due date")
    w("d/plays.md", "## Plays\n| action | owner | due date | signal |\n|---|---|---|---|\n| map contacts | csm | 2026-11-20 | 3 engaged |\n")
    case("play after notice deadline", 1, "NOT_BEFORE", "table", "d/plays.md", "--section", "Plays", "--date", "due date", "--before", "2026-11-15")
    case("plays dated before deadline", 0, "X_ROWS=1", "table", "d/plays.md", "--section", "Plays", "--date", "due date", "--before", "2026-11-30")
    w("d/s7.md", "## Slide 7: goals\n| goal | metric | target | their owner | our owner | date |\n|---|---|---|---|---|---|\n| cut DSO | days | 30 |  | csm | 2027-03-31 |\n")
    case("empty customer owner cell", 1, "EMPTY_CELL", "table", "d/s7.md", "--section", "Slide 7", "--nonempty", "their owner")
    w("d/ph.md", "Meet on <date>.\nOwner TBD.\n")
    case("skeleton placeholder", 1, "PLACEHOLDER d/ph.md:1 <date>", "placeholders", "d/ph.md")
    case("bare TBD", 1, "PLACEHOLDER d/ph.md:2 TBD", "placeholders", "d/ph.md")
    case("placeholder check on missing file", 2, "NOT_RUN", "placeholders", "d/none.md")
    case("clean file passes placeholders", 0, "X_FILES_CHECKED=1", "placeholders", "d/good.md")
    hdr = "account_id,arr,usage_raw,usage_pts,usage_src,breadth_raw,breadth_pts,breadth_src,total,band,stop_flag\n"
    w("h/ok.csv", hdr + "A-1,1000,0.9,30,u.csv,0.8,30,u.csv,60,Green,0\nA-2,2000,NOT_MEASURED,,,NOT_MEASURED,,,0,Unscored,0\nA-3,500,0.2,5,u.csv,0.3,5,u.csv,10,Red,1\n")
    case("health recomputes", 0, "ACCOUNTS_UNSCORED=1", "health", "h/ok.csv", "--green", "50", "--yellow", "30")
    w("h/bad.csv", hdr + "A-1,1000,0.9,30,u.csv,NOT_MEASURED,30,,60,Green,0\n")
    case("missing input scored as healthy", 1, "POINTS_FOR_MISSING_INPUT", "health", "h/bad.csv", "--green", "50", "--yellow", "30")
    w("b/all.csv", "account_id,band_at_lead,outcome\n" + "".join(f"A{i},Red,{'churned' if i < 6 else 'renewed'}\n" for i in range(20)))
    case("everything-Red model has no lift", 0, "BACKTEST_VERDICT=NO_SIGNAL", "backtest", "b/all.csv")
    w("b/good.csv", "account_id,band_at_lead,outcome\n" + "".join(f"A{i},{'Red' if i < 7 else 'Green'},{'churned' if i < 6 else 'renewed'}\n" for i in range(20)))
    case("informative model shows lift", 0, "LIFT=2.86", "backtest", "b/good.csv")
    w("inv/u.csv", "date,n\n2026-01-01,1\n2026-05-01,2\n")
    case("stale input flagged", 0, "STALE", "inventory", "--as-of", "2026-10-20", "inv")
    case("inventory of nothing does not pass", 2, "NOT_RUN", "inventory", "--as-of", "2026-10-20", "nothing-here")
    shutil.rmtree(root, ignore_errors=True)
    kv(SELF_TEST_CASES=len(res), SELF_TEST_FAILED=res.count(False))
    return 0 if res and all(res) else 1

def main(a):
    if not a: print(__doc__); return 2
    if a[0] == "--self-test": return self_test()
    f = {"inventory": c_inventory, "sweep": c_sweep, "health": c_health, "backtest": c_backtest, "numbers": c_numbers,
         "table": c_table, "placeholders": c_placeholders, "packets": c_packets}.get(a[0])
    if not f: print(f"NOT_RUN unknown subcommand {a[0]}"); return 2
    try: f(a)
    except NotRun as e: print("NOT_RUN", e); return 2
    return 1 if BAD else 0

if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
