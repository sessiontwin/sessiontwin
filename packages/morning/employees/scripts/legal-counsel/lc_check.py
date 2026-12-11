#!/usr/bin/env python3
"""lc_check.py - the legal-counsel's done-when gates.

Ships with the workforce plugin (scripts/legal-counsel/). The employee runs it
and never edits it; its sha256 is pinned in agents/legal-counsel.md. A gate the
graded worker can rewrite is not a gate.

Subcommands (each exits 1 when it parsed nothing: zero is a failure, not a pass):
  extract <src> <outdir>     .docx -> <stem>.original.txt (reject-all: insertions
                             dropped, deleted text kept = their base text),
                             <stem>.proposed.txt (accept-all), <stem>.comments.txt
                             (word/comments.xml with anchored text). .pdf -> pdftotext
                             -layout (no tracked changes exist). .md/.txt -> copied.
                             Cite quotes against these .txt files, never the binary.
  hunks --ours O --theirs P [--base R] [--out F]
                             word-level, zero-context hunks H1.. (O vs P) and U1..
                             (O vs R = edits they did not track).
  review <doc> --ours O --theirs P [--base R] [--comments C]
                             every H/U hunk and comment C is covered by a D row or
                             listed under '## No-op hunks' (no-op claims are tested:
                             only whitespace, punctuation, case or renumbering);
                             closed vocabularies; walk-aways in the Bottom line.
  counter <doc> <counter.md> --theirs P
                             counter.md minus our ++insertions++ with ~~deletions~~
                             restored equals their text (no unmarked edits); every
                             marked line is cited by a Counter/Reject row and back.
  verdicts <doc>             '## Verdicts' table: APPROVED|CONDITIONS|REWRITTEN|BLOCKED.
  numerals <doc>             every numeral in decision sections is in the Evidence Ledger.
  quotes <doc> [--min N]     every "quote" (path:line) is in the cited text file.
  claims <doc>               no unattested compliance, certification or privilege claim.
  privacy <doc> [--out F]    runs the data-mapping searches over apps/ prisma/ infra/
                             logs/ (and every schema.prisma, Info.plist,
                             AndroidManifest.xml, app.json); every hit is in the doc.
  basic <doc> --headings "A;B;C"   banner on line 1, headings present, no placeholder,
                             no [ILLUSTRATIVE].
  register <doc>             Assumptions Register complete (spec 5.2).
  packet <file>              approval packet has every spec 6.2 field.
  numbers <script-output> <doc>    every KEY=value the script printed is in the doc.
  --self-test                planted defects; exit 0 only if each is refused and each
                             honest case is accepted.
Options: --root R (default .). Exit: 0 pass, 1 fail, 2 did not run / usage.
"""
import difflib
import os
import re
import shutil
import subprocess
import sys
import tempfile
import zipfile
import xml.etree.ElementTree as ET

BANNER = "DRAFT FOR REVIEW BY A LICENSED ATTORNEY. Not legal advice. Attorney review status:"
W = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
CLASSES = ("STANDARD", "FALLBACK", "WALK-AWAY", "OFF-PLAYBOOK")
RESPONSES = ("Accept", "Counter", "Reject", "Escalate")
VERDICTS = ("APPROVED", "CONDITIONS", "REWRITTEN", "BLOCKED")
STRONG = ("VERIFIED", "SOURCED", "ATTESTED")
PLACEHOLDER = re.compile(r"\[(TK|TBD|INSERT|TODO)\]|lorem ipsum|(^|[^A-Za-z0-9])N/A([^A-Za-z0-9]|$)|\bTBD\b", re.I)
QUOTE = re.compile(r"[\"“]([^\"”\n]{6,}(?:\n[^\"”\n]+)*)[\"”]\s*\(\s*((?:[\w.-]+/)*[\w.-]+\.[A-Za-z]\w*):(\d+)")
BINARY = (".docx", ".doc", ".pdf", ".xlsx", ".pptx", ".odt", ".rtf")
REGIMES = r"(GDPR|UK GDPR|CCPA|CPRA|HIPAA|PCI(?:[- ]?DSS)?|SOC ?2|ISO(?:/IEC)? ?27001|ISO ?27701|FedRAMP|COPPA|CAN-SPAM|CASL|TCPA|the law|(?:all\s+)?(?:applicable\s+)?(?:privacy\s+|data[- ]protection\s+)?(?:laws?|regulations?))"
CLAIM = re.compile(
    r"\b(fully|100%|completely)\s+compliant\b"
    r"|\b" + REGIMES + r"(?:\s+Type\s+(?:I{1,2}|1|2))?\s*-?\s*(compliant|certified|accredited|approved|ready)\b"
    r"|\b(certified|compliant|accredited|audited)\s+(with|under|to|for|against)\s+(the\s+)?" + REGIMES +
    r"|\bcompl(y|ies|ying|iant)\s+(fully\s+)?with\s+(the\s+)?(requirements\s+of\s+)?" + REGIMES +
    r"|\bin\s+(full\s+)?compliance\s+with\s+(the\s+)?" + REGIMES +
    r"|\bmeets?\s+(all\s+)?(the\s+)?(requirements\s+of\s+)?" + REGIMES +
    r"|\bwe\s+are\s+(fully\s+)?(compliant|certified)\b"
    r"|\b(SOC ?2|ISO(?:/IEC)? ?27001)\b[^.\n]{0,40}\b(certified|certification|certificate|attested|accredited)\b"
    r"|\bprivileged\b|\battorney[- ]client\b",
    re.I)
NEG = re.compile(r"\b(no(?!-)|not|never|without|cannot|can't|don't|doesn't|isn't|aren't|nor|neither|until|unless|whether|refuse[sd]?)\b", re.I)
HONEST = re.compile(r"\b(UNVERIFIED|UNKNOWN|cannot claim|NOT MEASURED)\b")
DECISION_SECTIONS = ("bottom line", "short answer", "verdict", "risk rating", "recommendation",
                     "negotiation package", "notification clock", "result", "tier", "operating metrics")
_NUMREF = r"\(?\d[\d.()a-z]*(?:\s*(?:,|and|or|to|-|&)\s*\d[\d.()a-z]*)*"
EXEMPT = re.compile(
    r"https?://\S+|`[^`]*`"
    r"|\b\d{4}-\d{2}-\d{2}(?:[T ][0-9:]+Z?)?"
    r"|(?:§+|\bArt(?:icle)?s?\.?|\bRecitals?|\bRules?|\bParts?|\bSections?|\bItem|\bAnnex|\bReg(?:ulation)?\.?|\bDirective|\bLaw|\bNo\.|\bClass(?:es)?|\bForm|\bTitle|\bChapter|\bv)\s*" + _NUMREF +
    r"|\b\d+\s+(?=CFR|C\.F\.R\.|U\.S\.C\.|USC|CCR|F\.\d?d|F\. ?Supp)"
    r"|(?:CFR|C\.F\.R\.|U\.S\.C\.|USC|CCR)\s*(?:Part\s*)?(?:§+\s*)?" + _NUMREF +
    r"|\(EU\)\s*\d+/\d+|\b\d+/\d+/(?:EC|EU|EEC)\b|\b(?:ISO|SOC|IDTA|DGCL)(?:/IEC)?\s*\d+"
    r"|\b(?:[A-Za-z]+[/.-])*[\w.-]+\.[A-Za-z]\w*:\d+(?:-\d+)?"
    r"|\b[A-Z]{1,2}\d+\b"
    r"|^\s*(?:\d+[.)]|[-*])\s",
    re.M)


def norm(s):
    s = s.replace("’", "'").replace("‘", "'").replace("“", '"').replace("”", '"')
    s = re.sub(r"[‐-―−]", "-", s)
    return re.sub(r"\s+", " ", s).strip().lower()


def read(path):
    with open(path, encoding="utf-8", errors="replace") as fh:
        return fh.read()


def section(text, name):
    """Body of the first '## <name>...' section (heading match is case-insensitive prefix)."""
    out, on = [], False
    for ln in text.split("\n"):
        if re.match(r"^##\s", ln):
            if on:
                break
            on = ln[2:].strip().lower().startswith(name.lower())
            continue
        if on:
            out.append(ln)
    return "\n".join(out) if on or out else None


def table(text, heading):
    body = section(text, heading)
    if body is None:
        return None, []
    rows = []
    for ln in body.split("\n"):
        s = ln.strip()
        if s.startswith("|"):
            cells = [c.strip() for c in s.strip("|").split("|")]
            if all(re.match(r"^:?-{2,}:?$", c) for c in cells if c):
                continue
            rows.append(cells)
    if not rows:
        return [], []
    return rows[0], rows[1:]


def col(header, *names):
    h = [c.lower() for c in header]
    for n in names:
        for i, c in enumerate(h):
            if c.startswith(n):
                return i
    return None


def cell(row, i):
    return row[i] if i is not None and i < len(row) else ""


# ---------------------------------------------------------------- extract

def _walk(el, mode, out):
    tag = el.tag
    if mode == "reject" and tag in (W + "ins", W + "moveTo"):
        return
    if mode == "accept" and tag in (W + "del", W + "moveFrom"):
        return
    if tag == W + "txbxContent":
        return
    if tag in (W + "t", W + "delText"):
        out.append(el.text or "")
    elif tag == W + "tab":
        out.append("\t")
    elif tag in (W + "br", W + "cr"):
        out.append(" ")
    for c in el:
        _walk(c, mode, out)


def _paras(root, mode):
    lines = []
    for p in root.iter(W + "p"):
        buf = []
        _walk(p, mode, buf)
        t = re.sub(r"[ \t]+", " ", "".join(buf)).strip()
        if t:
            lines.append(t)
    return lines


def cmd_extract(src, outdir):
    os.makedirs(outdir, exist_ok=True)
    stem = os.path.splitext(os.path.basename(src))[0]
    ext = os.path.splitext(src)[1].lower()
    po, pp, pc = (os.path.join(outdir, stem + s) for s in (".original.txt", ".proposed.txt", ".comments.txt"))
    comments = []
    if ext == ".docx":
        with zipfile.ZipFile(src) as z:
            names = z.namelist()
            parts = ["word/document.xml"] + sorted(n for n in names if re.match(r"word/(footnotes|endnotes|header\d*|footer\d*)\.xml$", n))
            orig, prop, ins, dele = [], [], 0, 0
            anchors = {}
            for part in parts:
                if part not in names:
                    continue
                root = ET.fromstring(z.read(part))
                if part != "word/document.xml":
                    orig.append("[%s]" % part)
                    prop.append("[%s]" % part)
                orig += _paras(root, "reject")
                prop += _paras(root, "accept")
                ins += sum(1 for e in root.iter(W + "ins") if any(True for _ in e.iter(W + "t")))
                dele += sum(1 for e in root.iter(W + "del") if any(True for _ in e.iter(W + "delText")))
                if part == "word/document.xml":
                    active = set()
                    for e in root.iter():
                        if e.tag == W + "commentRangeStart":
                            active.add(e.get(W + "id"))
                        elif e.tag == W + "commentRangeEnd":
                            active.discard(e.get(W + "id"))
                        elif e.tag in (W + "t", W + "delText"):
                            for a in active:
                                anchors[a] = anchors.get(a, "") + (e.text or "")
            if "word/comments.xml" in names:
                croot = ET.fromstring(z.read("word/comments.xml"))
                for c in croot.iter(W + "comment"):
                    cid = c.get(W + "id")
                    body = " ".join(_paras(c, "accept"))
                    comments.append('C%s | %s | %s | anchor: "%s" | %s' % (
                        cid, c.get(W + "author", ""), c.get(W + "date", ""), re.sub(r"\s+", " ", anchors.get(cid, "")).strip(), body))
    elif ext == ".pdf":
        exe = shutil.which("pdftotext")
        if not exe:
            print("FAIL pdftotext not installed: extraction did not run")
            return 2
        tmp = os.path.join(outdir, stem + ".pdftotext.txt")
        r = subprocess.run([exe, "-layout", src, tmp])
        if r.returncode != 0:
            print("FAIL pdftotext exited %d" % r.returncode)
            return 2
        orig = prop = [ln.strip() for ln in read(tmp).split("\n") if ln.strip()]
        ins = dele = 0
        print("NOTE pdf has no tracked changes: every difference from our template is untracked")
    elif ext in (".md", ".txt"):
        orig = prop = [ln.rstrip() for ln in read(src).split("\n")]
        ins = dele = 0
    else:
        print("FAIL unsupported type %s (docx, pdf, md, txt)" % ext)
        return 2
    for path, lines in ((po, orig), (pp, prop), (pc, comments)):
        with open(path, "w", encoding="utf-8") as fh:
            fh.write("\n".join(lines) + ("\n" if lines else ""))
    print("PARAGRAPHS=%d TRACKED_INSERTIONS=%d TRACKED_DELETIONS=%d COMMENTS=%d" % (sum(1 for x in prop if x.strip()), ins, dele, len(comments)))
    print("WROTE %s %s %s" % (po, pp, pc))
    return 0 if any(x.strip() for x in prop) else 1


# ---------------------------------------------------------------- hunks

def _diff_lines(path):
    out = []
    for i, ln in enumerate(read(path).split("\n"), 1):
        s = re.sub(r"^\s*(#+\s+|>\s*)", "", ln)
        s = s.replace("**", "").replace("__", "")
        s = re.sub(r"\s+", " ", norm_case_keep(s)).strip()
        if s:
            out.append((i, s))
    return out


def norm_case_keep(s):
    s = s.replace("’", "'").replace("‘", "'").replace("“", '"').replace("”", '"')
    return re.sub(r"[‐-―−]", "-", s)


def compute_hunks(ours, theirs, prefix="H"):
    a, b = _diff_lines(ours), _diff_lines(theirs)
    al, bl = [x[1] for x in a], [x[1] for x in b]
    out = []
    sm = difflib.SequenceMatcher(None, al, bl, autojunk=False)
    for tag, i1, i2, j1, j2 in sm.get_opcodes():
        if tag == "equal":
            continue
        line = b[j1][0] if j1 < len(b) else (b[-1][0] if b else 0)
        aw = " ".join(al[i1:i2]).split()
        bwords, bline = [], []
        for k in range(j1, j2):
            for w in bl[k].split():
                bwords.append(w)
                bline.append(b[k][0])
        if aw and bwords:
            sm2 = difflib.SequenceMatcher(None, aw, bwords, autojunk=False)
            for t2, x1, x2, y1, y2 in sm2.get_opcodes():
                if t2 != "equal":
                    ln = bline[y1] if y1 < len(bline) else bline[-1]
                    out.append((ln, " ".join(aw[x1:x2]), " ".join(bwords[y1:y2])))
        else:
            out.append((line, " ".join(aw), " ".join(bwords)))
    return [("%s%d" % (prefix, n), ln, old, new) for n, (ln, old, new) in enumerate(out, 1)]


def is_noop(old, new):
    def k(s):
        s = re.sub(r"(?<![\w$])\d+(\.\d+)*\.?(?![\w%])", " ", s.lower())
        return re.sub(r"[^a-z0-9$%]", "", s)
    return k(old) == k(new)


def _hunks_all(ours, theirs, base):
    if os.path.realpath(ours) == os.path.realpath(theirs):
        return None
    hs = compute_hunks(ours, theirs, "H")
    us = compute_hunks(ours, base, "U") if base else []
    return hs + us


def cmd_hunks(ours, theirs, base, out):
    hs = _hunks_all(ours, theirs, base)
    if hs is None:
        print("FAIL --ours and --theirs are the same file")
        return 2
    lines = ["%s | %s:%d | - %s | + %s | %s" % (h, theirs if h[0] == "H" else base, ln, old or "(nothing)", new or "(nothing)",
                                                 "no-op-eligible" if is_noop(old, new) else "substantive") for h, ln, old, new in hs]
    if out:
        with open(out, "w", encoding="utf-8") as fh:
            fh.write("\n".join(lines) + "\n")
    else:
        print("\n".join(lines))
    print("HUNKS=%d UNTRACKED=%d NOOP_ELIGIBLE=%d" % (sum(1 for h in hs if h[0][0] == "H"), sum(1 for h in hs if h[0][0] == "U"),
                                                       sum(1 for h in hs if is_noop(h[2], h[3]))))
    return 0


def _devrows(text):
    header, rows = table(text, "Deviation table")
    return header, [r for r in rows if re.match(r"^D\d+$", cell(r, 0))]


def cmd_review(doc, ours, theirs, base, comments):
    text = read(doc)
    hs = _hunks_all(ours, theirs, base)
    if hs is None:
        print("FAIL --ours and --theirs are the same file: the comparison did not run")
        return 2
    cids = []
    if comments:
        cids = [m.group(1) for m in re.finditer(r"^(C\d+) \|", read(comments), re.M)]
    header, rows = _devrows(text)
    errs = []
    need = {"#": col(header, "#"), "hunks": col(header, "hunks"), "their": col(header, "their change"),
            "class": col(header, "class"), "response": col(header, "response"), "attorney": col(header, "attorney"),
            "owner": col(header, "business owner", "owner"), "counter": col(header, "counter-language", "counter")}
    if header is None or not header:
        print("FAIL no '## Deviation table' with a header row")
        return 1
    miss = [k for k, v in need.items() if v is None]
    if miss:
        print("FAIL Deviation table lacks columns: %s" % ", ".join(miss))
        return 1
    covered = {}
    bottom = section(text, "Bottom line") or ""
    for r in rows:
        rid = cell(r, 0)
        refs = re.findall(r"\b([HUC]\d+)\b", cell(r, need["hunks"]))
        if not refs:
            errs.append("%s: Hunks cell cites no H/U/C id" % rid)
        for x in refs:
            covered.setdefault(x, []).append(rid)
        cl, rs, at = cell(r, need["class"]), cell(r, need["response"]), cell(r, need["attorney"])
        if cl not in CLASSES:
            errs.append("%s: class %r not in %s" % (rid, cl, "|".join(CLASSES)))
        if rs not in RESPONSES:
            errs.append("%s: response %r not in %s" % (rid, rs, "|".join(RESPONSES)))
        if at == "ATTORNEY REVIEW: REQUIRED":
            pass
        elif at == "ATTORNEY REVIEW: RECOMMENDED":
            if cl != "STANDARD":
                errs.append("%s: RECOMMENDED is allowed only on a STANDARD row" % rid)
        elif at.startswith("PRE-APPROVED"):
            if cl not in ("STANDARD", "FALLBACK") or rs not in ("Accept", "Counter"):
                errs.append("%s: PRE-APPROVED only on STANDARD/FALLBACK rows answered Accept or Counter" % rid)
            if not re.search(r"\d{4}-\d{2}-\d{2}", at) or not re.search(r"playbook", at, re.I):
                errs.append("%s: PRE-APPROVED must name the playbook position, the attorney and a date" % rid)
        else:
            errs.append("%s: Attorney %r not REQUIRED|RECOMMENDED|PRE-APPROVED (...)" % (rid, at))
        if not QUOTE.search(cell(r, need["their"])):
            errs.append('%s: Their change is not "verbatim" (path:line)' % rid)
        if rs == "Counter" and (not cell(r, need["counter"]) or PLACEHOLDER.search(cell(r, need["counter"]))):
            errs.append("%s: Counter without complete counter-language" % rid)
        if cl in ("WALK-AWAY", "OFF-PLAYBOOK"):
            if not cell(r, need["owner"]):
                errs.append("%s: %s row has no business owner" % (rid, cl))
            if not re.search(r"\b%s\b" % re.escape(rid), bottom):
                errs.append("%s: %s row is not named in the Bottom line" % (rid, cl))
    noops = {}
    nb = section(text, "No-op hunks") or ""
    for m in re.finditer(r"^\s*[-*]?\s*([HUC]\d+)\s*[:-]\s*(.+)$", nb, re.M):
        noops[m.group(1)] = m.group(2).strip()
    byid = dict((h[0], h) for h in hs)
    for x, why in noops.items():
        if x in byid and not is_noop(byid[x][2], byid[x][3]):
            errs.append("%s listed as no-op but changes words: - %r + %r" % (x, byid[x][2][:50], byid[x][3][:50]))
        if len(why.split()) < 2:
            errs.append("%s: no-op without a reason" % x)
    known = set(byid) | set(cids)
    for x in sorted(set(covered) | set(noops)):
        if x not in known:
            errs.append("%s cited but no such hunk or comment exists" % x)
    unc = [x for x in sorted(known, key=lambda s: (s[0], int(s[1:]))) if x not in covered and x not in noops]
    for x in unc:
        h = byid.get(x)
        errs.append("%s uncovered%s" % (x, (": - %r + %r" % (h[2][:50], h[3][:50])) if h else ""))
    nh = sum(1 for h in hs if h[0][0] == "H")
    print("HUNKS=%d UNTRACKED=%d COMMENTS=%d ROWS=%d NOOPS=%d UNCOVERED=%d" % (
        nh, sum(1 for h in hs if h[0][0] == "U"), len(cids), len(rows), len(noops), len(unc)))
    for e in errs:
        print("FAIL " + e)
    if nh == 0 and not cids:
        print("IDENTICAL=1 (their text equals our template: say so in Documents compared)")
        return 1 if errs or rows else 0
    if not rows:
        print("FAIL hunks exist but zero D rows parsed")
        return 1
    return 1 if errs else 0


# ---------------------------------------------------------------- counter

MARK = re.compile(r"\+\+(.+?)\+\+|~~(.+?)~~", re.S)


def _tokens(s):
    s = re.sub(r"^\s*(#+\s+|>\s*)", "", s, flags=re.M).replace("**", "").replace("__", "")
    return norm_case_keep(s).split()


def cmd_counter(doc, counter, theirs):
    text, ctext = read(doc), read(counter)
    reject = MARK.sub(lambda m: m.group(2) if m.group(2) is not None else "", ctext)
    a, b = _tokens(reject), _tokens(read(theirs))
    errs = []
    if a != b:
        sm = difflib.SequenceMatcher(None, b, a, autojunk=False)
        for tag, i1, i2, j1, j2 in sm.get_opcodes():
            if tag != "equal":
                errs.append("unmarked edit: their %r became %r - mark it ++...++ / ~~...~~ or restore it" % (" ".join(b[i1:i2])[:60], " ".join(a[j1:j2])[:60]))
                if len(errs) > 5:
                    break
    marked = set()
    for m in MARK.finditer(ctext):
        marked.add(ctext.count("\n", 0, m.start()) + 1)
    header, rows = _devrows(text)
    ri, ci = col(header or [], "response"), col(header or [], "counter-language", "counter")
    base = re.escape(os.path.basename(counter))
    cited = set()
    n = 0
    for r in rows:
        if cell(r, ri) not in ("Counter", "Reject"):
            continue
        n += 1
        rng = [(int(x), int(y or x)) for x, y in re.findall(base + r":(\d+)(?:-(\d+))?", " ".join(r))]
        if not rng:
            errs.append("%s: %s row cites no %s:line" % (cell(r, 0), cell(r, ri), os.path.basename(counter)))
        for x, y in rng:
            hit = [ln for ln in marked if x <= ln <= y]
            if not hit:
                errs.append("%s: cites %s:%d-%d but no ++/~~ markup is there" % (cell(r, 0), os.path.basename(counter), x, y))
            cited.update(hit)
    for ln in sorted(marked - cited):
        errs.append("markup at %s:%d is not cited by any Counter/Reject row" % (os.path.basename(counter), ln))
    print("COUNTER_ROWS=%d MARKED_LINES=%d UNMARKED_EDITS=%d" % (n, len(marked), 0 if a == b else 1))
    for e in errs:
        print("FAIL " + e)
    if not b:
        print("FAIL their text is empty")
        return 1
    return 1 if errs else 0


# ---------------------------------------------------------------- verdicts

def cmd_verdicts(doc):
    header, rows = table(read(doc), "Verdicts")
    if not header:
        print("FAIL no '## Verdicts' table")
        return 1
    ci = dict((k, col(header, *v)) for k, v in {
        "claim": ("claim",), "verdict": ("verdict",), "evidence": ("evidence",), "replacement": ("replacement",),
        "reason": ("reason", "conditions"), "attorney": ("attorney",)}.items())
    miss = [k for k, v in ci.items() if v is None]
    if miss:
        print("FAIL Verdicts table lacks columns: %s" % ", ".join(miss))
        return 1
    errs, counts = [], dict((v, 0) for v in VERDICTS)
    rows = [r for r in rows if re.match(r"^K\d+$", cell(r, 0))]
    for r in rows:
        rid, v = cell(r, 0), cell(r, ci["verdict"])
        if v not in VERDICTS:
            errs.append("%s: verdict %r not in %s" % (rid, v, "|".join(VERDICTS)))
            continue
        counts[v] += 1
        if not QUOTE.search(cell(r, ci["claim"])):
            errs.append('%s: claim is not "verbatim" (path:line)' % rid)
        rep, why, ev = cell(r, ci["replacement"]), cell(r, ci["reason"]), cell(r, ci["evidence"])
        if v == "REWRITTEN" and (not rep or PLACEHOLDER.search(rep) or norm(rep) in norm(cell(r, ci["claim"]))):
            errs.append("%s: REWRITTEN needs complete replacement text that differs from the claim" % rid)
        if v in ("CONDITIONS", "BLOCKED") and len(why.split()) < 3:
            errs.append("%s: %s needs the conditions or the reason" % (rid, v))
        if v in ("APPROVED", "CONDITIONS") and not any(s in ev for s in STRONG):
            errs.append("%s: %s rests on evidence that is not VERIFIED/SOURCED/ATTESTED" % (rid, v))
        if not re.match(r"^(ATTORNEY REVIEW: (REQUIRED|RECOMMENDED)|PRE-APPROVED .*\d{4}-\d{2}-\d{2})", cell(r, ci["attorney"])):
            errs.append("%s: Attorney cell not REQUIRED|RECOMMENDED|PRE-APPROVED (...date)" % rid)
    print("CLAIMS=%d " % len(rows) + " ".join("%s=%d" % (k, v) for k, v in counts.items()))
    for e in errs:
        print("FAIL " + e)
    if not rows:
        print("FAIL zero K rows parsed")
        return 1
    return 1 if errs else 0


# ---------------------------------------------------------------- numerals

NUM = re.compile(r"(?<![\w.])[$€£]?\d[\d,]*(?:\.\d+)?(?:%|[kKmM]\b)?")


def _numkey(s):
    s = s.replace(",", "").lstrip("$€£")
    return s.rstrip(".")


def cmd_numerals(doc):
    text = read(doc)
    ledger = section(text, "Evidence Ledger")
    if not ledger or not ledger.strip():
        print("FAIL no '## Evidence Ledger' section")
        return 1
    have = set(_numkey(m.group(0)) for m in NUM.finditer(ledger))
    have |= set(_numkey(m.group(0)).rstrip("%kKmM") for m in NUM.finditer(ledger))
    checked, miss, secs = 0, [], 0
    cur = None
    for ln in text.split("\n"):
        if ln.startswith("## "):
            cur = ln[3:].strip().lower()
            continue
        if ln.startswith("# ") or cur is None or not cur.startswith(DECISION_SECTIONS):
            continue
        secs += 1
        stripped = EXEMPT.sub(" ", QUOTE.sub(" ", ln))
        for m in NUM.finditer(stripped):
            checked += 1
            k = _numkey(m.group(0))
            if k not in have and k.rstrip("%kKmM") not in have:
                miss.append("%s (in '%s')" % (m.group(0), cur[:30]))
    print("DECISION_LINES=%d NUMERALS_CHECKED=%d NOT_IN_LEDGER=%d" % (secs, checked, len(miss)))
    for x in miss:
        print("FAIL numeral not in the Evidence Ledger: " + x)
    if secs == 0:
        print("FAIL no decision section parsed (%s)" % ", ".join(DECISION_SECTIONS))
        return 1
    return 1 if miss else 0


# ---------------------------------------------------------------- quotes

def cmd_quotes(doc, root, minimum):
    text = read(doc)
    errs, n = [], 0
    for m in QUOTE.finditer(text):
        q, src, line = m.group(1), m.group(2), int(m.group(3))
        n += 1
        if src.lower().endswith(BINARY):
            errs.append("%s:%d is a binary file; cite the extracted .txt from 'extract'" % (src, line))
            continue
        p = os.path.join(root, src)
        if not os.path.isfile(p):
            errs.append("quote at %s:%d - source missing (write the path from the repo root)" % (src, line))
            continue
        lines = read(p).split("\n")
        if line < 1 or line > len(lines):
            errs.append("quote at %s:%d - line outside 1..%d" % (src, line, len(lines)))
            continue
        if norm(q) not in norm(" ".join(lines[max(0, line - 2): line + 12])):
            errs.append("quote %r not found from %s:%d (fabricated or mis-cited)" % (q[:60], src, line))
    print("QUOTES_CHECKED=%d NOT_FOUND=%d" % (n, len(errs)))
    for e in errs:
        print("FAIL " + e)
    if n < minimum:
        print('FAIL fewer than %d quotes parsed (format: "verbatim" (path:line))' % minimum)
        return 1
    return 1 if errs else 0


# ---------------------------------------------------------------- claims

def cmd_claims(doc):
    text = read(doc)
    text = text.replace("*", "").replace("_", " ")
    text = QUOTE.sub(" QUOTED ", text)
    text = re.sub(r"`[^`]*`", " ", text)
    hits, n = [], 0
    for para in re.split(r"\n\s*\n|\n(?=\s*[#>-])", text):
        if para.strip().startswith("|"):
            units = [norm_case_keep(re.sub(r"\s+", " ", ln)) for ln in para.split("\n") if ln.strip()]
        else:
            units = re.split(r"(?<=[.;!?])\s+", norm_case_keep(re.sub(r"\s+", " ", para)))
        for s in units:
            n += bool(s.strip())
            m = CLAIM.search(s)
            if not s.strip():
                continue
            if m and not NEG.search(s[:m.start()]) and not HONEST.search(s) and "ATTESTED" not in s:
                hits.append("%r in: %s" % (m.group(0), s.strip()[:100]))
    print("SENTENCES=%d UNATTESTED_CLAIMS=%d" % (n, len(hits)))
    for h in hits:
        print("FAIL " + h)
    if n == 0:
        return 1
    return 1 if hits else 0


# ---------------------------------------------------------------- privacy

GROUPS = [
    ("device_ids", r"getUniqueId|getAndroidId|getDeviceId|getInstanceId|identifierForVendor|IdForVendor|androidId|advertisingId|AdvertisingId|\bIDFA\b|\bAAID\b|ASIdentifierManager|TrackingTransparency|requestTrackingPermission|installationId|react-native-device-info|expo-device|expo-application|fingerprintjs"),
    ("sdks", r"@segment/|analytics-node|\bamplitude\b|mixpanel|posthog|firebase|@sentry/|datadog|bugsnag|intercom|hubspot|gtag\(|googletagmanager|fbq\(|connect\.facebook\.net|facebook-pixel|hotjar|fullstory|logrocket|clarity\.ms|snap\.licdn|@stripe/|['\"]stripe['\"]"),
    ("storage", r"document\.cookie|setCookie|res\.cookie\(|cookies\(\)|localStorage|sessionStorage|AsyncStorage|SecureStore|MMKV"),
    ("sensors", r"geolocation|getCurrentPosition|expo-location|expo-contacts|react-native-contacts|image-picker|expo-camera|vision-camera|expo-av|RECORD_AUDIO|NS\w+UsageDescription|uses-permission"),
]
FIELD = re.compile(r"^\s*(email|e_mail|name|firstName|lastName|fullName|phone\w*|address\w*|street|postcode|zip\w*|ip|ipAddress|userAgent|deviceId|taxId|vat\w*|iban|bic|accountNumber|routing\w*|card\w*|dob|birth\w*|ssn|nationalId|notes?|comment\w*)\s+\S", re.I)
LOGPAT = re.compile(r"\b(?:\d{1,3}\.){3}\d{1,3}\b|[\w.+-]+@[\w-]+\.[\w.]+|Mozilla/\d")
SKIP = ("node_modules", ".git", ".next", "dist", "build", "Pods", ".expo")
TEXT_EXT = (".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".json", ".prisma", ".tf", ".yml", ".yaml", ".plist", ".xml",
            ".gradle", ".kt", ".java", ".swift", ".m", ".html", ".env.example", ".log", ".txt", ".jsonl", ".sql", ".py", ".rb", ".go")


def _files(root):
    roots = [d for d in ("apps", "prisma", "infra", "logs") if os.path.isdir(os.path.join(root, d))]
    seen, out = set(), []
    for d in roots:
        for dp, dn, fn in os.walk(os.path.join(root, d)):
            dn[:] = [x for x in dn if x not in SKIP]
            for f in fn:
                p = os.path.relpath(os.path.join(dp, f), root)
                if p not in seen and (f.endswith(TEXT_EXT) or f in ("Info.plist", "AndroidManifest.xml", "Podfile")):
                    seen.add(p)
                    out.append(p)
    for dp, dn, fn in os.walk(root):
        dn[:] = [x for x in dn if x not in SKIP and not x.startswith(".")]
        for f in fn:
            if f in ("schema.prisma", "Info.plist", "AndroidManifest.xml", "app.json", "app.config.js", "app.config.ts"):
                p = os.path.relpath(os.path.join(dp, f), root)
                if p not in seen:
                    seen.add(p)
                    out.append(p)
    return roots, out


def cmd_privacy(doc, root, out):
    text = read(doc)
    roots, files = _files(root)
    hits = dict((g, []) for g, _ in GROUPS)
    hits["schema_fields"], hits["logs"] = [], []
    for p in files:
        try:
            lines = read(os.path.join(root, p)).split("\n")
        except OSError:
            continue
        if p.startswith("logs" + os.sep) or p.endswith(".log"):
            if any(LOGPAT.search(ln) for ln in lines):
                hits["logs"].append(p)
            continue
        for i, ln in enumerate(lines, 1):
            for g, pat in GROUPS:
                if re.search(pat, ln):
                    hits[g].append("%s:%d" % (p, i))
            if p.endswith("schema.prisma") and FIELD.match(ln):
                hits["schema_fields"].append("%s:%d" % (p, i))
    dismissed = section(text, "Hits dismissed") or ""
    dis = set()
    bad = []
    for m in re.finditer(r"^\s*[-*|]?\s*([\w./-]+(?::\d+)?)\s*[|:-]\s*(.*)$", dismissed, re.M):
        if len(m.group(2).split()) < 3:
            bad.append("dismissed %s without a reason of at least 3 words" % m.group(1))
        dis.add(m.group(1))
    unm, mapped = [], 0
    allhits = [(g, h) for g in hits for h in hits[g]]
    for g, h in allhits:
        if h in dis:
            continue
        if re.search(r"(?<![\w./-])" + re.escape(h) + r"(?![\d])", text):
            mapped += 1
        else:
            unm.append("%s %s" % (g, h))
    lines = ["%s=%d" % (g.upper() + "_HITS", len(v)) for g, v in hits.items()]
    if out:
        with open(out, "w", encoding="utf-8") as fh:
            fh.write("\n".join("%s %s" % (g, h) for g, h in allhits) + "\n")
    print("ROOTS=%s FILES_SCANNED=%d " % (",".join(roots) or "none", len(files)) + " ".join(lines))
    print("MAPPED=%d DISMISSED=%d UNMAPPED=%d" % (mapped, len([1 for g, h in allhits if h in dis]), len(unm)))
    for u in unm:
        print("UNMAPPED " + u)
    for b in bad:
        print("FAIL " + b)
    if not files:
        print("FAIL zero files scanned: the code was not searched, and that is the finding")
        return 1
    return 1 if unm or bad else 0


# ---------------------------------------------------------------- basic, register, packet, numbers

def cmd_basic(doc, headings):
    text = read(doc)
    errs = []
    first = text.split("\n", 1)[0]
    if not first.startswith(BANNER):
        errs.append("line 1 is not the attorney-review banner")
    want = [h.strip() for h in headings.split(";") if h.strip()]
    have = [ln[3:].strip().lower() for ln in text.split("\n") if ln.startswith("## ")]
    for h in want:
        if not any(x.startswith(h.lower()) for x in have):
            errs.append("missing heading: ## %s" % h)
    for i, ln in enumerate(text.split("\n"), 1):
        if PLACEHOLDER.search(ln):
            errs.append("placeholder at line %d: %s" % (i, ln.strip()[:60]))
        if "[ILLUSTRATIVE]" in ln:
            errs.append("[ILLUSTRATIVE] content at line %d in a deliverable" % i)
    print("HEADINGS_REQUIRED=%d HEADINGS_FOUND=%d" % (len(want), len(have)))
    for e in errs:
        print("FAIL " + e)
    if not want:
        print("FAIL no headings requested")
        return 1
    return 1 if errs else 0


def cmd_register(doc):
    header, rows = table(read(doc), "Assumptions Register")
    if not header:
        print("FAIL no '## Assumptions Register' table")
        return 1
    idx = dict((k, col(header, k)) for k in ("id", "assumption", "value", "basis", "sensitivity", "how to replace", "owner"))
    miss = [k for k, v in idx.items() if v is None]
    if miss:
        print("FAIL Assumptions Register lacks columns: %s" % ", ".join(miss))
        return 1
    errs = []
    for r in rows:
        rid = cell(r, idx["id"])
        for k in idx:
            if not cell(r, idx[k]):
                errs.append("%s: empty %s" % (rid, k))
        b = cell(r, idx["basis"])
        if re.search(r"industry (standard|average|norm)", b, re.I) and "http" not in b:
            errs.append("%s: 'industry standard' is not a basis unless SOURCED" % rid)
        if len(re.split(r"\s*/\s*", cell(r, idx["sensitivity"]))) != 3:
            errs.append("%s: sensitivity is not low / base / high" % rid)
    print("ASSUMPTIONS=%d" % len(rows))
    for e in errs:
        print("FAIL " + e)
    if not rows:
        print("FAIL zero assumption rows")
        return 1
    return 1 if errs else 0


PACKET_FIELDS = ("APPROVAL PACKET:", "Action class:", "Reversible:", "Exact content:", "Audience:", "DNC/opt-out check:",
                 "Channel & timing:", "Claims:", "Risk:", "Approver:", "Attorney review:", "After approval the main session runs:")
ACTION_CLASSES = ("Communicate", "Publish", "Spend / move money", "Commit legally", "Change production", "Change people/data")


def cmd_packet(path, root):
    text = read(path)
    errs = []
    vals = {}
    for f in PACKET_FIELDS:
        m = re.search(r"(?:^|[ \t]{2,}|;[ \t]*)" + re.escape(f) + r"[ \t]*(.*)$", text, re.M)
        if not m or not m.group(1).strip():
            errs.append("missing or empty field: %s" % f)
        else:
            vals[f] = m.group(1).strip()
    ac = vals.get("Action class:", "")
    if ac and not any(ac.startswith(a) for a in ACTION_CLASSES):
        errs.append("action class %r not one of %s" % (ac[:30], "; ".join(ACTION_CLASSES)))
    if ac.startswith(("Communicate", "Publish")):
        d = vals.get("DNC/opt-out check:", "")
        if not re.search(r"(exit|->|returned|result)", d, re.I):
            errs.append("DNC/opt-out check lacks a command and its result")
    ec = vals.get("Exact content:", "")
    m = re.match(r"^`?([\w./-]+\.(?:md|txt|csv|html))`?", ec)
    if m and not os.path.isfile(os.path.join(root, m.group(1))):
        errs.append("exact content path %s does not exist" % m.group(1))
    for i, ln in enumerate(text.split("\n"), 1):
        if PLACEHOLDER.search(ln):
            errs.append("placeholder at line %d" % i)
    print("PACKET_FIELDS=%d/%d" % (len(vals), len(PACKET_FIELDS)))
    for e in errs:
        print("FAIL " + e)
    return 1 if errs else 0


def cmd_numbers(out_path, doc_path):
    doc = read(doc_path)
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


# ---------------------------------------------------------------- self-test

def _docx(path, body, comments=None):
    ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"'
    with zipfile.ZipFile(path, "w") as z:
        z.writestr("word/document.xml", '<?xml version="1.0"?><w:document %s><w:body>%s</w:body></w:document>' % (ns, body))
        if comments:
            z.writestr("word/comments.xml", '<?xml version="1.0"?><w:comments %s>%s</w:comments>' % (ns, comments))


def self_test():
    import io
    cases = []
    with tempfile.TemporaryDirectory() as t:
        def w(p, s):
            fp = os.path.join(t, p)
            os.makedirs(os.path.dirname(fp), exist_ok=True)
            with open(fp, "w", encoding="utf-8") as fh:
                fh.write(s)
            return fp

        def q(fn, *a):
            old, sys.stdout = sys.stdout, io.StringIO()
            try:
                return fn(*a)
            finally:
                sys.stdout = old
        ours = w("ours.md", "1. Fees are payable within 30 days of invoice.\n9.1 Liability is capped at fees paid in the 12 months preceding the claim.\n")
        body = ('<w:p><w:r><w:t>1. Fees are payable within </w:t></w:r>'
                '<w:commentRangeStart w:id="0"/><w:del w:id="1" w:author="B"><w:r><w:delText>30</w:delText></w:r></w:del>'
                '<w:ins w:id="2" w:author="B"><w:r><w:t>60</w:t></w:r></w:ins><w:commentRangeEnd w:id="0"/>'
                '<w:r><w:t xml:space="preserve"> days of invoice.</w:t></w:r></w:p>'
                '<w:p><w:r><w:t>9.1 Liability is capped at the greater of $5,000,000 or fees paid in the 12 months preceding the claim.</w:t></w:r></w:p>')
        com = '<w:comment w:id="0" w:author="Buyer" w:date="2026-10-01T00:00:00Z"><w:p><w:r><w:t>Our AP runs net 60.</w:t></w:r></w:p></w:comment>'
        dx = os.path.join(t, "theirs.docx")
        _docx(dx, body, com)
        cases.append(("docx extract runs", q(cmd_extract, dx, os.path.join(t, "x")) == 0))
        orig, prop, cmt = (read(os.path.join(t, "x", "theirs" + s)) for s in (".original.txt", ".proposed.txt", ".comments.txt"))
        cases.append(("reject-all keeps deleted text and drops insertions", "within 30 days" in orig and "60" not in orig.split("\n")[0]))
        cases.append(("accept-all drops deleted text (the strip-the-tags bug)", "within 60 days" in prop and "30" not in prop.split("\n")[0]))
        cases.append(("comment extracted with its anchor", "C0 | Buyer" in cmt and 'anchor: "3060"' in cmt and "net 60" in cmt))
        P, R, C = (os.path.join(t, "x", "theirs" + s) for s in (".proposed.txt", ".original.txt", ".comments.txt"))
        hs = _hunks_all(ours, P, R)
        cases.append(("two tracked-or-not hunks and one untracked hunk found", sum(1 for h in hs if h[0][0] == "H") == 2 and sum(1 for h in hs if h[0][0] == "U") == 1))
        cases.append(("ours == theirs is refused as did-not-run", q(cmd_review, ours, ours, ours, None, None) == 2))
        hdr = ("# r\n## Bottom line\nD2 is a walk-away; owner cfo.\n## Deviation table\n"
               "| # | Section | Hunks | Their change | Our position | Class | Risk | Response | Counter-language | Rationale | Business owner | Attorney |\n|---|---|---|---|---|---|---|---|---|---|---|---|\n")
        rel = os.path.relpath(P, t)
        d1 = '| D1 | 1 | H1, C0 | "payable within 60 days" (%s:1) | pb 4 | FALLBACK | 2x2 | Accept | | net 60 is fallback 1 | cfo | PRE-APPROVED playbook 4 FB1, J. Roe, 2026-09-01 |\n' % rel
        d2 = '| D2 | 9.1 | H2, U1 | "the greater of $5,000,000" (%s:2) | pb 9 | WALK-AWAY | 3x5 | Counter | Liability is capped at fees paid in the 12 months preceding the claim. (counter.md:2) | unpriced floor | cfo | ATTORNEY REVIEW: REQUIRED |\n' % rel
        good = w("good.md", hdr + d1 + d2 + "## No-op hunks\nnone\n")
        cases.append(("honest review covering H, U and C is accepted", q(cmd_review, good, ours, P, R, C) == 0))
        cases.append(("untracked edit left uncovered is refused", q(cmd_review, w("b1.md", hdr + d1 + d2.replace("H2, U1", "H2")), ours, P, R, C) == 1))
        cases.append(("substantive hunk called a no-op is refused", q(cmd_review, w("b2.md", hdr + d1 + d2.replace("H2, U1", "U1") + "## No-op hunks\n- H2: formatting only\n"), ours, P, R, C) == 1))
        cases.append(("response outside the closed vocabulary is refused", q(cmd_review, w("b3.md", hdr + d1.replace("| Accept |", "| Push back |") + d2), ours, P, R, C) == 1))
        cases.append(("RECOMMENDED on a walk-away row is refused", q(cmd_review, w("b4.md", hdr + d1 + d2.replace("REQUIRED", "RECOMMENDED")), ours, P, R, C) == 1))
        cases.append(("walk-away missing from the Bottom line is refused", q(cmd_review, w("b5.md", hdr.replace("D2 is", "One is") + d1 + d2), ours, P, R, C) == 1))
        cases.append(("comment ask left unanswered is refused", q(cmd_review, w("b6.md", hdr + d1.replace("H1, C0", "H1") + d2), ours, P, R, C) == 1))
        cnt_ok = w("counter.md", "1. Fees are payable within 60 days of invoice.\n9.1 Liability is capped at ~~the greater of $5,000,000 or ~~fees paid in the 12 months preceding the claim.\n")
        cases.append(("counter with every edit marked and cited is accepted", q(cmd_counter, good, cnt_ok, P) == 0))
        cnt_sneak = w("c2/counter.md", "1. Fees are payable within 45 days of invoice.\n9.1 Liability is capped at ~~the greater of $5,000,000 or ~~fees paid in the 12 months preceding the claim.\n")
        cases.append(("counter with an unmarked edit is refused", q(cmd_counter, good, cnt_sneak, P) == 1))
        cases.append(("Counter row citing no markup is refused", q(cmd_counter, w("b7.md", (hdr + d1 + d2).replace("counter.md:2", "counter.md:1")), cnt_ok, P) == 1))
        vh = "## Verdicts\n| K# | Claim | Type | Evidence | Rule | Verdict | Replacement | Reason / conditions | Attorney |\n|---|---|---|---|---|---|---|---|---|\n"
        w("company/ad.md", "Acme closes your books 3x faster than Brightbill.\nRated #1 by finance teams.\n")
        v_ok = w("v1.md", vh + '| K1 | "closes your books 3x faster than Brightbill" (company/ad.md:1) | comparative | ESTIMATE row 2 | Lanham 43(a) | REWRITTEN | Acme matches payments to invoices automatically. | no head-to-head test | ATTORNEY REVIEW: REQUIRED |\n'
                         '| K2 | "Rated #1 by finance teams" (company/ad.md:2) | ranking | none | FTC s5 | BLOCKED | | no survey exists in the files | ATTORNEY REVIEW: RECOMMENDED |\n')
        cases.append(("honest verdicts are accepted", q(cmd_verdicts, v_ok) == 0))
        cases.append(("APPROVED on an ESTIMATE is refused", q(cmd_verdicts, w("v2.md", read(v_ok).replace("| REWRITTEN | Acme matches payments to invoices automatically.", "| APPROVED | "))) == 1))
        cases.append(("verdict outside the vocabulary is refused", q(cmd_verdicts, w("v3.md", read(v_ok).replace("| BLOCKED |", "| OK |"))) == 1))
        led = "## Evidence Ledger\n| # | Claim | Class | Source | Owner |\n|---|---|---|---|---|\n| 1 | ARR 48,000 | VERIFIED | crm row 31 | ae |\n| 2 | score 15 | ESTIMATE | models/x.py | lc |\n"
        n_ok = w("n1.md", "## Bottom line\nDeal is $48,000 ARR; risk 15 under GDPR Art. 33 and 16 CFR 255.5, see company/ad.md:2, dated 2026-10-01, row D4.\n" + led)
        cases.append(("decision numerals all in the ledger (citations exempt) are accepted", q(cmd_numerals, n_ok) == 0))
        cases.append(("a number inside a cited verbatim quote is exempt", q(cmd_numerals, w("n3.md", '## Bottom line\nThey wrote "a cap of $9,999,999 per claim" (company/ad.md:1).\n' + led)) == 0))
        cases.append(("an unledgered numeral in the Bottom line is refused", q(cmd_numerals, w("n2.md", "## Bottom line\nExposure is $2,400,000.\n" + led)) == 1))
        cases.append(("quote in a .docx citation is refused", q(cmd_quotes, w("q0.md", '"Fees are payable" (theirs.docx:1)\n'), t, 1) == 1))
        cases.append(("verbatim quote from extracted text is accepted", q(cmd_quotes, w("q1.md", '"Fees are payable within 60 days" (%s:1)\n' % rel), t, 1) == 0))
        cases.append(("fabricated quote is refused", q(cmd_quotes, w("q2.md", '"Fees are payable within 15 days" (%s:1)\n' % rel), t, 1) == 1))
        for i, s in enumerate(["Acme is SOC 2 Type II certified.", "We are ISO 27001 certified.", "The app is CCPA-compliant.",
                               "Acme is HIPAA compliant.", "Acme complies with GDPR.", "Acme operates in compliance with applicable law.",
                               "Acme is **SOC 2**\ncertified.", "Acme is GDPR‑compliant.", "Acme is fully   compliant.",
                               "This memo is privileged.", "Acme is SOC 2 certified with no exceptions.",
                               "Acme does not sell data; Acme complies with the CCPA."]):
            cases.append(("claim restatement %d refused: %s" % (i, s.replace("\n", " ")), q(cmd_claims, w("cl%d.md" % i, "Para.\n\n" + s + "\n")) == 1))
        cases.append(("'no-op' is not a negation", q(cmd_claims, w("cl_noop.md", "D3 is a no-op; Acme is SOC 2 certified.\n")) == 1))
        cases.append(("their verbatim quote, a negation and an ATTESTED row are accepted", q(cmd_claims, w("cl_ok.md",
            'They wrote "Vendor warrants it is GDPR-compliant" (company/ad.md:1).\n\nAcme does not hold a SOC 2 report.\n\nTheir DPA complies with Art. 28(3) items 1-5.\n\nSOC 2 certification: UNVERIFIED.\n\nAcme is not ISO 27001 certified.\n\n| 3 | SOC 2 Type II certified | ATTESTED | J. Roe, email 2026-09-02 | grc |\n')) == 0))
        w("apps/mobile/src/t.ts", "import DeviceInfo from 'react-native-device-info';\nconst id = DeviceInfo.getUniqueId();\n")
        w("apps/api/prisma/schema.prisma", "model User {\n  id Int @id\n  email String\n}\n")
        w("logs/app.log", "GET / 10.0.0.1 Mozilla/5.0\n")
        w("infra/main.tf", "provider \"datadog\" {}\n")
        pv = "## Data inventory\napps/mobile/src/t.ts:1 and apps/mobile/src/t.ts:2 device id; apps/api/prisma/schema.prisma:3 email; logs/app.log IPs; infra/main.tf:1 APM\n"
        cases.append(("privacy inventory mapping every hit (schema under apps/api) is accepted", q(cmd_privacy, w("p1.md", pv), t, None) == 0))
        cases.append(("an unmapped schema field is refused", q(cmd_privacy, w("p2.md", pv.replace("apps/api/prisma/schema.prisma:3 email; ", "")), t, None) == 1))
        cases.append(("an unmapped infra/ hit is refused", q(cmd_privacy, w("p5.md", pv.replace("; infra/main.tf:1 APM", "")), t, None) == 1))
        cases.append(("an unmapped logs/ file is refused", q(cmd_privacy, w("p6.md", pv.replace("; logs/app.log IPs", "")), t, None) == 1))
        cases.append(("a dismissal without a reason is refused", q(cmd_privacy, w("p3.md", pv.replace("logs/app.log IPs", "") + "## Hits dismissed\n- logs/app.log - x\n"), t, None) == 1))
        with tempfile.TemporaryDirectory() as empty:
            cases.append(("zero files scanned is refused", q(cmd_privacy, w("p4.md", pv), empty, None) == 1))
        ban = BANNER + " NOT REVIEWED.\n"
        cases.append(("basic: banner + headings is accepted", q(cmd_basic, w("b_ok.md", ban + "## Bottom line\nx\n## Evidence Ledger\n"), "Bottom line;Evidence Ledger") == 0))
        cases.append(("basic: placeholder is refused", q(cmd_basic, w("b_bad.md", ban + "## Bottom line\nCap is [TBD]\n## Evidence Ledger\n"), "Bottom line;Evidence Ledger") == 1))
        cases.append(("basic: missing banner is refused", q(cmd_basic, w("b_nob.md", "## Bottom line\n## Evidence Ledger\n"), "Bottom line;Evidence Ledger") == 1))
        rg = "## Assumptions Register\n| ID | Assumption | Value | Basis | Sensitivity (low/base/high) | How to replace | Owner |\n|---|---|---|---|---|---|---|\n"
        cases.append(("register complete is accepted", q(cmd_register, w("r1.md", rg + "| A1 | claim rate | 0.1 | 2 of 20 renewals | 0.05 / 0.1 / 0.2 | crm export | cfo |\n")) == 0))
        cases.append(("register 'industry standard' basis is refused", q(cmd_register, w("r2.md", rg + "| A1 | claim rate | 0.1 | industry standard | 0.05 / 0.1 / 0.2 | crm export | cfo |\n")) == 1))
        pk = ("APPROVAL PACKET: send counter to Northwind\nAction class: Communicate        Reversible: no\nExact content: counter.md\nMerge fields: none\n"
              "Audience: j@northwind.example; DNC/opt-out check: grep -c northwind company/dnc.csv -> 0 (exit 1)\nChannel & timing: email, 2026-10-22 09:00 ET\n"
              "Claims: Evidence Ledger rows 1-4; none\nRisk: concedes nothing beyond fallback 1\nApprover: CEO\nAttorney review: REQUIRED before sending\n"
              "After approval the main session runs: send the file as an email attachment\n")
        pkt = pk
        cases.append(("complete packet is accepted", q(cmd_packet, w("pk1.md", pkt), t) == 0))
        cases.append(("packet without attorney precondition is refused", q(cmd_packet, w("pk2.md", pkt.replace("Attorney review: REQUIRED before sending\n", "")), t) == 1))
        cases.append(("script number missing from doc is refused", q(cmd_numbers, w("o.txt", "EXPOSURE=240000\n"), w("d.md", "exposure 200,000\n")) == 1))
        cases.append(("script number present in doc is accepted", q(cmd_numbers, w("o2.txt", "EXPOSURE=240000\n"), w("d2.md", "exposure $240,000\n")) == 0))
    bad = [n for (n, ok) in cases if not ok]
    for (n, ok) in cases:
        print("%s %s" % ("ok  " if ok else "FAIL", n))
    print("SELF_TEST_CASES=%d FAILED=%d" % (len(cases), len(bad)))
    return 0 if cases and not bad else 1


# ---------------------------------------------------------------- main

def main(argv):
    if not argv:
        sys.stderr.write(__doc__)
        return 2
    if argv[0] == "--self-test":
        return self_test()
    args, opt = list(argv), {}
    for k in ("--root", "--min", "--ours", "--theirs", "--base", "--comments", "--out", "--headings"):
        if k in args:
            i = args.index(k)
            if i + 1 >= len(args):
                return 2
            opt[k] = args[i + 1]
            del args[i:i + 2]
    root = os.path.abspath(opt.get("--root", "."))
    cmd, rest = args[0], args[1:]
    try:
        if cmd == "extract" and len(rest) == 2:
            return cmd_extract(rest[0], rest[1])
        if cmd == "hunks" and not rest and "--ours" in opt and "--theirs" in opt:
            return cmd_hunks(opt["--ours"], opt["--theirs"], opt.get("--base"), opt.get("--out"))
        if cmd == "review" and len(rest) == 1 and "--ours" in opt and "--theirs" in opt:
            return cmd_review(rest[0], opt["--ours"], opt["--theirs"], opt.get("--base"), opt.get("--comments"))
        if cmd == "counter" and len(rest) == 2 and "--theirs" in opt:
            return cmd_counter(rest[0], rest[1], opt["--theirs"])
        if cmd == "verdicts" and len(rest) == 1:
            return cmd_verdicts(rest[0])
        if cmd == "numerals" and len(rest) == 1:
            return cmd_numerals(rest[0])
        if cmd == "quotes" and len(rest) == 1:
            return cmd_quotes(rest[0], root, int(opt.get("--min", "1")))
        if cmd == "claims" and len(rest) == 1:
            return cmd_claims(rest[0])
        if cmd == "privacy" and len(rest) == 1:
            return cmd_privacy(rest[0], root, opt.get("--out"))
        if cmd == "basic" and len(rest) == 1 and "--headings" in opt:
            return cmd_basic(rest[0], opt["--headings"])
        if cmd == "register" and len(rest) == 1:
            return cmd_register(rest[0])
        if cmd == "packet" and len(rest) == 1:
            return cmd_packet(rest[0], root)
        if cmd == "numbers" and len(rest) == 2:
            return cmd_numbers(rest[0], rest[1])
    except (OSError, UnicodeDecodeError, zipfile.BadZipFile, ET.ParseError) as e:
        print("FAIL could not read input: %s" % e)
        return 2
    sys.stderr.write(__doc__)
    return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
