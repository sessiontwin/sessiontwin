#!/usr/bin/env python3
"""se_check.py - the sales-engineer's done-when gates.

Ships with the workforce plugin (scripts/sales-engineer/). The employee runs
it and never edits it; its sha256 is pinned in agents/sales-engineer.md. A
gate the graded worker can rewrite is not a gate.

Subcommands (every one exits 1 when it parsed nothing: zero is a failure):
  answers <csv> [--root R] [--expect-ids FILE]
      Questionnaire / RFP answers. Columns required:
      id,section,question,answer,response_text,status,evidence,owner,reviewer,notes
      optional: max_chars (the portal's per-answer limit).
  poc <md> [--root R]        POC plan: success-criteria and agreed-fields tables.
  readout <md>               POC readout: PASS/FAIL/INCONCLUSIVE per criterion.
  cites <file> [--root R]    every repo-relative path:line resolves at HEAD.
  quotes <file> [--root R] [--min N]
      every  "quote" (path:line)  is in the source, whitespace-normalised, from
      the cited line on (quotes wrap across transcript lines).
  numbers <script-output> <doc>   every KEY=value the script printed is in the doc.
  --self-test                planted defects; exit 0 only if each is refused and
                             each honest case is accepted.
Exit: 0 pass, 1 fail, 2 usage error.
"""
import csv
import io
import os
import re
import sys
import tempfile

STATUSES = ("ATTESTED", "VERIFIED-IN-CODE", "UNVERIFIED", "UNKNOWN")
ANSWERS = ("Yes", "No", "Partial")
NA_PREFIX = "Not applicable to our service - "
REQUIRED = ("id", "section", "question", "answer", "response_text", "status", "evidence", "owner", "reviewer", "notes")
CLAIM = re.compile(r"certif|\bSOC ?2\b|\bISO ?27001\b|\bcomplian(t|ce)\b|\bHIPAA\b|\bPCI\b|FedRAMP|bank-grade|military-grade|guarantee|audited", re.I)
NEGATION = re.compile(r"\b(no|not|never|without|cannot|can't|don't|doesn't|do not|does not|is not|are not|have not|has not|neither|nor)\b", re.I)
PLACEHOLDER = re.compile(r"\[(TK|TBD|INSERT|TODO)\]|lorem ipsum|\bN/A\b|\bTBD\b", re.I)
CITE = re.compile(r"(?<![\w/.:-])((?:[\w.-]+/)*[\w.-]+\.[A-Za-z][\w]*):(\d+)(?:-(\d+))?")
QUOTE = re.compile(r"[\"“]([^\"”\n]{8,}(?:\n[^\"”\n]+)*)[\"”]\s*\(\s*((?:[\w.-]+/)*[\w.-]+\.[A-Za-z]\w*):(\d+)")


def norm(s):
    return re.sub(r"\s+", " ", s.replace("’", "'")).strip().lower()


def file_lines(root, path):
    p = os.path.join(root, path)
    if not os.path.isfile(p):
        return None
    with open(p, encoding="utf-8", errors="replace") as fh:
        return fh.read().split("\n")


def check_cites_in(text, root, where):
    errs, n = [], 0
    for m in CITE.finditer(text):
        path, a, b = m.group(1), int(m.group(2)), m.group(3)
        if re.match(r"^\d+(\.\d+)*$", path):  # 1.5:2 is a number, not a path
            continue
        n += 1
        lines = file_lines(root, path)
        if lines is None:
            errs.append("%s: %s:%s - no such repo-relative file (write the path from the repo root)" % (where, path, a))
            continue
        last = int(b) if b else a
        count = len(lines) - (1 if lines and lines[-1] == "" else 0)
        if a < 1 or last > count or last < a:
            errs.append("%s: %s:%s - line outside 1..%d" % (where, path, m.group(0).split(":", 1)[1], count))
    return n, errs


def sentences(text):
    return [s for s in re.split(r"(?<=[.;!?])\s+|\n", text) if s.strip()]


def cmd_answers(path, root, expect_ids=None):
    with open(path, newline="", encoding="utf-8") as fh:
        rows = list(csv.DictReader(fh))
    errs = []
    if rows:
        missing = [c for c in REQUIRED if c not in rows[0]]
        if missing:
            print("MISSING_COLUMNS=%s" % ",".join(missing))
            return 1
    counts = dict((s, 0) for s in STATUSES)
    n_no = n_partial = over = 0
    for i, r in enumerate(rows, 2):
        rid = "row %d (id %s)" % (i, r.get("id", ""))
        st = (r["status"] or "").strip()
        ans = (r["answer"] or "").strip()
        txt = r["response_text"] or ""
        ev = (r["evidence"] or "").strip()
        if st not in STATUSES:
            errs.append("%s: status %r not one of %s" % (rid, st, "|".join(STATUSES)))
        else:
            counts[st] += 1
        if ans not in ANSWERS and not (ans.startswith(NA_PREFIX) and len(ans) > len(NA_PREFIX) + 3):
            errs.append("%s: answer %r not Yes|No|Partial|'%s<reason>'" % (rid, ans, NA_PREFIX))
        n_no += ans == "No"
        n_partial += ans == "Partial"
        if st in ("ATTESTED", "VERIFIED-IN-CODE") and not ev:
            errs.append("%s: %s with empty evidence" % (rid, st))
        if st == "VERIFIED-IN-CODE":
            n, ce = check_cites_in(ev, root, rid)
            if n == 0:
                errs.append("%s: VERIFIED-IN-CODE evidence has no repo-relative path:line" % rid)
            errs.extend(ce)
        if st in ("UNVERIFIED", "UNKNOWN") and (not (r["owner"] or "").strip() or not (r["notes"] or "").strip()):
            errs.append("%s: %s needs an owner and, in notes, the question that resolves it" % (rid, st))
        if st != "ATTESTED":
            for s in sentences(txt):
                if CLAIM.search(s) and not NEGATION.search(s):
                    errs.append("%s: affirmative claim %r in a row that is not ATTESTED" % (rid, s.strip()[:80]))
        if PLACEHOLDER.search(txt):
            errs.append("%s: placeholder in response_text" % rid)
        lim = (r.get("max_chars") or "").strip()
        if lim:
            if not lim.isdigit():
                errs.append("%s: max_chars %r is not an integer" % (rid, lim))
            elif len(txt) > int(lim):
                over += 1
                errs.append("%s: response_text %d chars > portal limit %s" % (rid, len(txt), lim))
    print("ROWS=%d ATTESTED=%d VERIFIED_IN_CODE=%d UNVERIFIED=%d UNKNOWN=%d ANSWER_NO=%d ANSWER_PARTIAL=%d OVER_LIMIT=%d" % (
        len(rows), counts["ATTESTED"], counts["VERIFIED-IN-CODE"], counts["UNVERIFIED"], counts["UNKNOWN"], n_no, n_partial, over))
    if expect_ids:
        with open(expect_ids, encoding="utf-8") as fh:
            want = [x.strip() for x in fh if x.strip()]
        got = [(r["id"] or "").strip() for r in rows]
        stray = sorted(set(got) - set(want))
        remaining = [x for x in want if x not in set(got)]
        print("EXPECTED=%d ANSWERED=%d REMAINING=%d" % (len(want), len(want) - len(remaining), len(remaining)))
        if remaining:
            print("REMAINING_IDS=%s" % ",".join(remaining))
        if stray:
            errs.append("ids not in the prospect's question list: %s" % ",".join(stray))
        if not want:
            errs.append("expect-ids file is empty")
    for e in errs:
        print("FAIL " + e)
    if not rows:
        print("FAIL zero rows parsed")
        return 1
    return 1 if errs else 0


def md_table(text, heading):
    """Rows (list of cells) of the first table under a '## <heading>' line."""
    lines = text.split("\n")
    start = None
    for i, ln in enumerate(lines):
        if re.match(r"^##\s+" + re.escape(heading), ln, re.I):
            start = i + 1
            break
    if start is None:
        return None
    rows = []
    for ln in lines[start:]:
        if ln.startswith("## "):
            break
        if ln.strip().startswith("|"):
            cells = [c.strip() for c in ln.strip().strip("|").split("|")]
            if all(re.match(r"^:?-{2,}:?$", c) for c in cells if c):
                continue
            rows.append(cells)
    return rows


def col(header, *names):
    h = [c.lower() for c in header]
    for n in names:
        for i, c in enumerate(h):
            if n in c:
                return i
    return None


def cmd_poc(path, root):
    text = open(path, encoding="utf-8").read()
    errs = []
    crit = md_table(text, "Success criteria")
    if not crit or len(crit) < 2:
        print("FAIL zero success criteria parsed (need a table under '## Success criteria')")
        return 1
    hdr, body = crit[0], crit[1:]
    ix = dict(thr=col(hdr, "threshold"), own=col(hdr, "buyer owner"), agr=col(hdr, "agreement"), evd=col(hdr, "can we meet", "our evidence"))
    for k, v in ix.items():
        if v is None:
            errs.append("success-criteria header lacks the %s column" % k)
    if errs:
        for e in errs:
            print("FAIL " + e)
        return 1
    agreed = 0
    for r in body:
        cid = r[0] if r else "?"
        g = lambda k: r[ix[k]] if ix[k] < len(r) else ""
        if not re.search(r"\d", g("thr")):
            errs.append("criterion %s: threshold has no number" % cid)
        if not g("own"):
            errs.append("criterion %s: no buyer owner" % cid)
        a = g("agr").upper()
        if not (a.startswith("AGREED") or a.startswith("PROPOSED")):
            errs.append("criterion %s: agreement must start AGREED or PROPOSED" % cid)
        if a.startswith("AGREED") and not re.search(r"ATTESTED", a):
            errs.append("criterion %s: AGREED without 'ATTESTED: who, where'" % cid)
        agreed += a.startswith("AGREED")
        e = g("evd")
        if not e:
            errs.append("criterion %s: no evidence that we can meet the threshold" % cid)
        elif "NOT MEASURED" in e.upper() and not a.startswith("PROPOSED"):
            errs.append("criterion %s: feasibility NOT MEASURED but threshold is AGREED" % cid)
        _, ce = check_cites_in(e, root, "criterion %s" % cid)
        errs.extend(ce)
    fields = md_table(text, "Agreed fields") or []
    nf = 0
    if len(fields) >= 2:
        fh, fb = fields[0], fields[1:]
        oi = col(fh, "our field")
        for r in fb:
            nf += 1
            cell = r[oi] if oi is not None and oi < len(r) else ""
            n, ce = check_cites_in(cell, root, "field row %s" % (r[0] if r else "?"))
            if n == 0 and "GAP" not in cell.upper():
                errs.append("field row %s: our field has no path:line and is not GAP" % (r[0] if r else "?"))
            errs.extend(ce)
    print("CRITERIA=%d AGREED=%d PROPOSED=%d FIELD_ROWS=%d" % (len(body), agreed, len(body) - agreed, nf))
    for e in errs:
        print("FAIL " + e)
    return 1 if errs or not body else 0


def cmd_readout(path):
    text = open(path, encoding="utf-8").read()
    t = md_table(text, "Results")
    if not t or len(t) < 2:
        print("FAIL zero result rows parsed (need a table under '## Results')")
        return 1
    hdr, body = t[0], t[1:]
    ri, mi, ei = col(hdr, "result"), col(hdr, "measured"), col(hdr, "evidence")
    if None in (ri, mi, ei):
        print("FAIL results header needs result, measured and evidence columns")
        return 1
    errs, c = [], {"PASS": 0, "FAIL": 0, "INCONCLUSIVE": 0}
    for r in body:
        cid = r[0]
        res = (r[ri] if ri < len(r) else "").upper().strip()
        if res not in c:
            errs.append("criterion %s: result %r not PASS|FAIL|INCONCLUSIVE" % (cid, res))
            continue
        c[res] += 1
        if res == "PASS" and (not re.search(r"\d", r[mi] if mi < len(r) else "") or not (r[ei] if ei < len(r) else "")):
            errs.append("criterion %s: PASS without a measured number and evidence" % cid)
    ov = re.search(r"^##\s+Overall[^\n]*\n+([^\n]+)", text, re.M | re.I)
    overall = (ov.group(1) if ov else "").upper()
    if not ov:
        errs.append("no '## Overall' line")
    elif re.search(r"\bPASS\b", overall) and (c["FAIL"] or c["INCONCLUSIVE"]) and "NOT" not in overall:
        errs.append("overall reads PASS with %d FAIL and %d INCONCLUSIVE" % (c["FAIL"], c["INCONCLUSIVE"]))
    print("CRITERIA=%d PASS=%d FAIL=%d INCONCLUSIVE=%d" % (len(body), c["PASS"], c["FAIL"], c["INCONCLUSIVE"]))
    for e in errs:
        print("FAIL " + e)
    return 1 if errs else 0


def cmd_cites(path, root):
    text = open(path, encoding="utf-8").read()
    text = re.sub(r"https?://\S+", " ", text)
    n, errs = check_cites_in(text, root, os.path.basename(path))
    print("CITES_CHECKED=%d BROKEN=%d" % (n, len(errs)))
    for e in errs:
        print("FAIL " + e)
    return 1 if errs or n == 0 else 0


def cmd_quotes(path, root, minimum=1):
    text = open(path, encoding="utf-8").read()
    errs, n = [], 0
    for m in QUOTE.finditer(text):
        q, src, line = m.group(1), m.group(2), int(m.group(3))
        n += 1
        lines = file_lines(root, src)
        if lines is None:
            errs.append("quote at %s:%d - source missing" % (src, line))
            continue
        window = norm(" ".join(lines[max(0, line - 2): line + 12]))
        if norm(q) not in window:
            errs.append("quote %r not found from %s:%d (fabricated or mis-cited)" % (q[:60], src, line))
    print("QUOTES_CHECKED=%d NOT_FOUND=%d" % (n, len(errs)))
    for e in errs:
        print("FAIL " + e)
    if n < minimum:
        print("FAIL fewer than %d quotes parsed (format: \"verbatim\" (path:line))" % minimum)
        return 1
    return 1 if errs else 0


def cmd_numbers(out_path, doc_path):
    doc = open(doc_path, encoding="utf-8").read()
    flat = doc.replace(",", "")
    n, miss = 0, []
    for ln in open(out_path, encoding="utf-8"):
        for k, v in re.findall(r"\b([A-Z][A-Z0-9_]+)=(-?[\d.]+%?)", ln):
            n += 1
            if v not in doc and v not in flat:
                miss.append("%s=%s" % (k, v))
    print("NUMBERS_CHECKED=%d MISSING=%d" % (n, len(miss)))
    for x in miss:
        print("FAIL printed but not in the document: " + x)
    return 1 if miss or n == 0 else 0


def self_test():
    cases = []
    with tempfile.TemporaryDirectory() as t:
        def w(p, s):
            fp = os.path.join(t, p)
            os.makedirs(os.path.dirname(fp), exist_ok=True)
            with open(fp, "w", encoding="utf-8") as fh:
                fh.write(s)
            return fp
        w("infra/rds.tf", "resource \"aws_db_instance\" \"main\" {\n  storage_encrypted = true\n}\n")
        w("company/notes/acme.md", "Controller: honestly month-end matching takes most\nof the first week, every single month.\n")
        hdr = ",".join(REQUIRED) + ",max_chars\n"

        def answers(rows):
            fp = w("a.csv", hdr + "".join(rows))
            buf = io.StringIO()
            old, sys.stdout = sys.stdout, buf
            try:
                return cmd_answers(fp, t)
            finally:
                sys.stdout = old
        good = '1,Enc,Encrypted at rest? Options: Yes / No / N/A,Yes,Database storage is encrypted (infra/rds.tf:2).,VERIFIED-IN-CODE,infra/rds.tf:2,grc-compliance-manager,,,\n'
        cases.append(("verified row with N/A only in the question column is accepted", answers([good]) == 0))
        cases.append(("honest No about SOC 2 is accepted", answers(['2,Cert,Do you hold SOC 2?,No,No. We do not hold a SOC 2 report.,UNVERIFIED,,grc-compliance-manager,,Who confirms no report exists?,\n']) == 0))
        cases.append(("'SOC 2 certified' in a VERIFIED-IN-CODE row is refused", answers(['3,Cert,SOC 2?,Yes,We are SOC 2 certified.,VERIFIED-IN-CODE,infra/rds.tf:2,grc-compliance-manager,,,\n']) == 1))
        cases.append(("VERIFIED-IN-CODE with empty evidence is refused", answers(['4,Enc,At rest?,Yes,Encrypted.,VERIFIED-IN-CODE,,grc-compliance-manager,,,\n']) == 1))
        cases.append(("basename-only citation is refused", answers(['5,Enc,At rest?,Yes,Encrypted.,VERIFIED-IN-CODE,rds.tf:2,grc-compliance-manager,,,\n']) == 1))
        cases.append(("N/A in response_text is refused", answers(['6,Enc,At rest?,Partial,N/A,UNKNOWN,,grc-compliance-manager,,Ask platform,\n']) == 1))
        cases.append(("answer over the portal limit is refused", answers(['7,Enc,At rest?,Yes,Database storage is encrypted at rest.,VERIFIED-IN-CODE,infra/rds.tf:2,grc-compliance-manager,,,10\n']) == 1))
        cases.append(("UNKNOWN without owner is refused", answers(['8,DR,RTO?,Partial,Unknown today.,UNKNOWN,,,,,\n']) == 1))
        cases.append(("zero rows is refused", answers([]) == 1))
        old, sys.stdout = sys.stdout, io.StringIO()
        try:
            crit = "## Success criteria\n| ID | capability | procedure | metric | threshold | data set | measured by | buyer owner | agreement | can we meet it (evidence) |\n|---|---|---|---|---|---|---|---|---|---|\n"
            p_ok = w("ok.md", crit + "| SC1 | sync | post D1 | created | 500 of 500 in 15 min | D1 | AP lead | AP lead | PROPOSED | infra/rds.tf:2 |\n")
            p_bad = w("bad.md", crit + "| SC1 | sync | post D1 | created | quickly | D1 | AP lead | AP lead | PROPOSED | infra/rds.tf:2 |\n")
            p_agreed_nm = w("nm.md", crit + "| SC1 | sync | post D1 | created | 500 in 15 min | D1 | AP lead | AP lead | AGREED (ATTESTED: J. Doe, email 10-14) | NOT MEASURED |\n")
            cases.append(("POC with numeric threshold is accepted", cmd_poc(p_ok, t) == 0))
            cases.append(("POC criterion with no numeric threshold is refused", cmd_poc(p_bad, t) == 1))
            cases.append(("AGREED threshold with feasibility NOT MEASURED is refused", cmd_poc(p_agreed_nm, t) == 1))
            cases.append(("POC with no criteria table is refused", cmd_poc(w("none.md", "# nothing\n"), t) == 1))
            cases.append(("citation past end of file is refused", cmd_cites(w("c1.md", "see infra/rds.tf:40\n"), t) == 1))
            cases.append(("valid citation is accepted", cmd_cites(w("c2.md", "see infra/rds.tf:2\n"), t) == 0))
            cases.append(("zero citations is refused", cmd_cites(w("c3.md", "no cites\n"), t) == 1))
            cases.append(("quote wrapped across lines is accepted", cmd_quotes(w("q1.md", 'They said "month-end matching takes most of the first week" (company/notes/acme.md:1).\n'), t) == 0))
            cases.append(("fabricated quote is refused", cmd_quotes(w("q2.md", 'They said "matching is painless" (company/notes/acme.md:1).\n'), t) == 1))
            rd = "## Results\n| ID | threshold | measured | result | evidence |\n|---|---|---|---|---|\n| SC1 | 500 | 500 | PASS | run.log |\n| SC2 | 15 min | not produced | INCONCLUSIVE | |\n"
            cases.append(("readout calling INCONCLUSIVE an overall PASS is refused", cmd_readout(w("r1.md", rd + "## Overall\nPASS - proceed to paper\n")) == 1))
            cases.append(("honest readout is accepted", cmd_readout(w("r2.md", rd + "## Overall\nINCONCLUSIVE - SC2 evidence not produced\n")) == 0))
            cases.append(("script number missing from doc is refused", cmd_numbers(w("o.txt", "WIN_RATE=0.31\n"), w("d.md", "rate 0.30\n")) == 1))
            cases.append(("script number present in doc is accepted", cmd_numbers(w("o2.txt", "ARR_AT_STAKE=184000\n"), w("d2.md", "$184,000 at stake\n")) == 0))
        finally:
            sys.stdout = old
    bad = [n for (n, ok) in cases if not ok]
    for (n, ok) in cases:
        print("%s %s" % ("ok  " if ok else "FAIL", n))
    print("SELF_TEST_CASES=%d FAILED=%d" % (len(cases), len(bad)))
    return 0 if cases and not bad else 1


def main(argv):
    if not argv:
        sys.stderr.write(__doc__)
        return 2
    if argv[0] == "--self-test":
        return self_test()
    args = list(argv)
    opt = {}
    for k in ("--root", "--expect-ids", "--min"):
        if k in args:
            i = args.index(k)
            if i + 1 >= len(args):
                return 2
            opt[k] = args[i + 1]
            del args[i:i + 2]
    root = os.path.abspath(opt.get("--root", "."))
    cmd, rest = args[0], args[1:]
    try:
        if cmd == "answers" and len(rest) == 1:
            return cmd_answers(rest[0], root, opt.get("--expect-ids"))
        if cmd == "poc" and len(rest) == 1:
            return cmd_poc(rest[0], root)
        if cmd == "readout" and len(rest) == 1:
            return cmd_readout(rest[0])
        if cmd == "cites" and len(rest) == 1:
            return cmd_cites(rest[0], root)
        if cmd == "quotes" and len(rest) == 1:
            return cmd_quotes(rest[0], root, int(opt.get("--min", "1")))
        if cmd == "numbers" and len(rest) == 2:
            return cmd_numbers(rest[0], rest[1])
    except (OSError, UnicodeDecodeError, csv.Error) as e:
        print("FAIL could not read input: %s" % e)
        return 2
    sys.stderr.write(__doc__)
    return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
