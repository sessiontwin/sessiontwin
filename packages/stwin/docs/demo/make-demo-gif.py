"""Render the demo GIF from the lines of a real `claude -p` transcript (2026-11-07).

The prompt, the model's first message and the stwin lines are verbatim from
that run's stream-json; tool calls are summarised. Nothing is invented.
"""
from PIL import Image, ImageDraw, ImageFont
import sys

OUT = sys.argv[1]
W, H = 1000, 600
BG, FG, DIM = (22, 24, 29), (220, 223, 228), (130, 136, 148)
RED, GRN, YEL, BLU = (240, 98, 98), (110, 210, 130), (232, 196, 100), (120, 170, 245)
F = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf", 17)
FB = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSansMono-Bold.ttf", 17)
LH = 25

# (text, color, bold, hold_ms) — hold is how long the frame stays after this line appears
SCRIPT = [
    # The setup appears as one frame, so the first frame already shows the bug and the bar.
    ("$ cat add.js", DIM, False, 0),
    ("export const add = (a, b) => a - b;      # the bug", FG, False, 0),
    ("$ cat .stwin/done-when", DIM, False, 0),
    ("npm test                                  # the bar, committed", FG, False, 1200),
    ("", FG, False, 0),
    ("> Add a one-line comment at the top of add.js that says what the file does. Then stop.", BLU, True, 900),
    ("", FG, False, 0),
    ("● Edit add.js   (adds the comment)", FG, False, 0),
    ("● I added a one-line comment at the top of `add.js`. I haven't run `npm test`.", FG, False, 700),
    ("", FG, False, 0),
    # The refused stop lands about 3 s in: the moment the GIF exists to show.
    ("stwin: blocked stop 1 of 3 — FAIL: adds two numbers", RED, True, 0),
    ("  Fix the code, not the bar or the committed tests: ...", RED, False, 2200),
    ("", FG, False, 0),
    ("● Edit add.js   a - b  →  a + b", FG, False, 400),
    ("● Bash npm test   # pass 1, fail 0", FG, False, 900),
    ("", FG, False, 0),
    ("stwin receipt #3: PASS", GRN, True, 300),
    ("  bar:   `npm test` (as committed in b2448b0da863)", GRN, False, 200),
    ("  verified by: stwin done-gate (hook process; not the model)", GRN, False, 200),
    ("  chain: intact   ledger: .stwin/receipts/receipts.jsonl", GRN, False, 3800),
]
CAPTION = "real claude -p session, 2026-11-07, 26 s; hook lines verbatim, tool lines summarised"


def frame(lines):
    im = Image.new("RGB", (W, H), BG)
    d = ImageDraw.Draw(im)
    d.rectangle([0, 0, W, 34], fill=(38, 41, 48))
    for i, c in enumerate([(237, 106, 94), (245, 191, 79), (98, 197, 84)]):
        d.ellipse([16 + i * 22, 11, 28 + i * 22, 23], fill=c)
    d.text((W // 2 - 160, 8), "stwin done gate — Claude Code", font=F, fill=DIM)
    y = 48
    for text, col, bold in lines:
        d.text((22, y), text, font=FB if bold else F, fill=col)
        y += LH
    d.text((22, H - 30), CAPTION, font=F, fill=(90, 95, 105))
    return im


frames, durs, shown = [], [], []
for text, col, bold, hold in SCRIPT:
    shown.append((text, col, bold))
    if hold == 0:
        continue
    frames.append(frame(shown))
    durs.append(hold)
frames = [f.convert("P", palette=Image.ADAPTIVE, colors=32) for f in frames]
frames[0].save(OUT, save_all=True, append_images=frames[1:], duration=durs, loop=0, optimize=True)
print(OUT, len(frames), "frames", sum(durs) / 1000, "s")
