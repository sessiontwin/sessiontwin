#!/usr/bin/env python3
"""aecheck.py - the account-executive's checker. Ships in scripts/account-executive/; run from the repo root.
  nums DOC OUT|- [RECORD]   every numeral in DOC is printed by the script (OUT) or held in the Evidence Ledger /
                            Assumptions Register of DOC or of RECORD (the working record); no high case in the
                            executive summary. OUT '-' = no script: ledger coverage only.
  quote PATH:LINE "QUOTE"   the quote is at that line (or the 5 after it)
  selftest                  run at install, not per task
exit 0 pass; 1 refused; 2 did not run
"""
import os, re, sys, tempfile
N = re.compile(r'(?<![\w.,])\d+(?:,\d{3})*(?:\.\d+)?%?')
M = 'Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec'; X = re.compile(rf'`[^`]*`|\b\d{{4}}-\d\d-\d\d\b|\b(?:19|20)\d\d\b|[\w./-]+:\d+(?:-\d+)?|\b\d{{1,2}} (?:{M})|(?:{M})[a-z]* \d{{1,2}}\b')
def norm(s): return re.sub(r'\s+', ' ', s.translate(str.maketrans('‘’“”–— ', "''\"\"-- "))).strip()
def nums(doc, out, rec=None):  # out '-' = no script: ledger coverage only; rec = the working record
    kv = [] if out == '-' else [l.strip().split('=', 1) for l in open(out) if '=' in l]
    vals = lambda keep: {n for k, v in kv if keep(k) for n in N.findall(v)}
    shown, high = vals(lambda k: not k.startswith('DEBUG_')), vals(lambda k: k.endswith('_HIGH')) - vals(lambda k: not k.endswith('_HIGH'))
    sec, body, led = '', [], set()
    for l in open(doc, encoding='utf-8'):
        sec = l[3:].strip().lower() if l.startswith('## ') else sec
        c = X.sub(' ', l)
        if sec.startswith(('evidence ledger', 'assumptions register')): led.update(N.findall(c.split('|', 2)[-1]))
        else: body += [(sec, n) for n in N.findall(c)]
    rsec = ''
    for l in (open(rec, encoding='utf-8') if rec else []):
        rsec = l.lstrip('#').strip().lower() if l.startswith('#') else rsec
        if rsec.startswith(('evidence ledger', 'assumptions register')) and l.startswith('|'): led.update(N.findall(X.sub(' ', l).split('|', 2)[-1]))
    orph = sorted({n for _, n in body if n not in shown | led})
    miss = sorted(shown - {n for _, n in body})
    hl = sorted({n for s, n in body if s.startswith('executive summary') and n in high})
    print(f'NUMS={len(body)} SCRIPT={len(shown)} ORPHANS={orph} MISSING={miss} HIGH_IN_HEADLINE={hl}')
    return 2 if out != '-' and not (body and shown) else 1 if orph or miss or hl else 0
def quote(ref, q):  # ref = path:line of the quote's first line
    path, _, ln = ref.rpartition(':')
    if len(norm(q)) < 8 or not ln.isdigit() or not os.path.isfile(path): print('DID NOT RUN', ref); return 2
    lines = open(path, encoding='utf-8').read().splitlines()
    hit, anywhere = norm(q) in norm(' '.join(lines[int(ln) - 1:int(ln) + 5])), norm(q) in norm(' '.join(lines))
    print('FOUND' if hit else 'WRONG LINE' if anywhere else 'NOT FOUND', ref); return 0 if hit else 1
def selftest():
    d = tempfile.mkdtemp()
    def f(n, s): open(os.path.join(d, n), 'w', encoding='utf-8').write(s); return os.path.join(d, n)
    out, led = f('o', 'PAYBACK_BASE=7\nPAYBACK_HIGH=4\nDEBUG_X=99\n'), '## Sensitivity\nHigh 4.\n## Evidence Ledger\n| 1 | saves 12 | ESTIMATE |\n'
    t = f('t', 'x\n' * 8 + 'the user said “month-end takes\nmost of the week”\n')
    cases = [(nums(f('a', '## Executive summary\nPayback 7, saves 12 by 3 Nov 2026.\n' + led), out), 0),
             (nums(f('b', '## Executive summary\nPayback 7, saves 13.\n' + led), out), 1),
             (nums(f('c', '## Executive summary\nSaves 12.\n' + led), out), 1),
             (nums(f('e', '## Executive summary\nPayback 4 to 7.\n' + led), out), 1),
             (quote(t + ':9', '"month-end takes most of the week"'), 0), (quote(t + ':9', 'month-end is easy for us'), 1),
             (quote(t + ':1', 'month-end takes most of the week'), 1), (quote(t + ':9', ''), 2), (quote(d + '/none:1', 'month-end takes'), 2),
             (nums(f('g', '## Executive summary\nPayback 7, saves 12, 3 seats.\n## Sensitivity\nHigh 4.\n'), out, f('r', '# Record\n## Evidence Ledger\n| 1 | saves 12; 3 seats | VERIFIED |\n')), 0),
             (nums(f('h', '## Executive summary\nPayback 7, saves 12, 3 seats.\n## Sensitivity\nHigh 4.\n'), out, f('r2', '# Record\n## Notes\n3 seats, saves 12\n')), 1)]
    bad = [i for i, (got, want) in enumerate(cases) if got != want]; print(f'SELFTEST {len(cases) - len(bad)}/{len(cases)} failed={bad}')
    return 1 if bad or len(cases) != 11 else 0
if __name__ == '__main__':
    a, arity = sys.argv[1:], {'nums': (3, 4), 'quote': (3,), 'selftest': (1,)}
    try: sys.exit({'nums': nums, 'quote': quote, 'selftest': selftest}[a[0]](*a[1:]) if a and len(a) in arity.get(a[0], ()) else 2)
    except (OSError, ValueError, KeyError) as e: print('DID NOT RUN', e); sys.exit(2)
