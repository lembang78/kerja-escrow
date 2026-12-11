#!/usr/bin/env python3
"""Assemble KerjaEscrow demo video from real preprod CLI logs + frontend capture.
English gTTS voiceover, burned-in subtitles, Ken Burns motion. No mock data:
every terminal frame is verbatim output captured by run-demo.sh."""
import os, re, subprocess, sys, textwrap
from PIL import Image, ImageDraw, ImageFont

HERE = os.path.dirname(os.path.abspath(__file__))
LOGS, FRAMES = os.path.join(HERE, "logs"), os.path.join(HERE, "frames")
TMP = "/tmp/kerja-demo"; os.makedirs(TMP, exist_ok=True); os.makedirs(FRAMES, exist_ok=True)
W, H = 1280, 720
NAVY, TEAL, BG, CARD = (11,42,74), (14,124,134), (8,18,32), (13,27,45)
WHITE, GREY, GREEN, AMBER, RED, CYAN = (240,246,252),(170,185,200),(74,222,128),(251,191,36),(248,113,113),(103,232,249)
F = lambda n, s: ImageFont.truetype(f"/usr/share/fonts/truetype/dejavu/DejaVuSans{'-Bold' if n=='b' else ''}.ttf", s)
FM = lambda s, b=False: ImageFont.truetype(f"/usr/share/fonts/truetype/dejavu/DejaVuSansMono{'-Bold' if b else ''}.ttf", s)

def log(name):
    p = os.path.join(LOGS, name)
    return open(p).read().strip() if os.path.exists(p) else f"(missing {name})"

def shorten(line):
    # keep tx hashes full (wrapped), shorten long addresses for readability
    return re.sub(r"addr_test1[a-z0-9]{40,}", lambda m: m.group(0)[:22] + "…" + m.group(0)[-6:], line)

def wrap_mono(line, width=76):
    line = shorten(line.rstrip())
    if len(line) <= width: return [line]
    return textwrap.wrap(line, width, subsequent_indent="    ", break_long_words=True, break_on_hyphens=False)

def color_of(line):
    if line.startswith("$"): return WHITE
    if "PAUSED" in line or "rejected" in line.lower() or "Error" in line or "error" in line: return RED
    if "LOCKED" in line: return GREEN
    if "DELIVERED" in line: return AMBER
    if "CLOSED" in line: return CYAN
    if line.strip().startswith("tx:") or "tx:" in line: return CYAN
    if "Escrow" in line or "balance" in line: return GREEN
    return GREY

def base(title, kicker="KerjaEscrow · Cardano preprod · live demo"):
    img = Image.new("RGB", (W, H), BG); d = ImageDraw.Draw(img)
    d.rectangle([0, 0, W, 92], fill=NAVY)
    d.text((48, 18), title, font=F("b", 34), fill=WHITE)
    d.text((48, 60), kicker, font=F("", 19), fill=CYAN)
    d.rectangle([0, 92, W, 96], fill=TEAL)
    return img, d

def terminal_frame(fname, title, blocks):
    """blocks: list of raw log texts shown as one terminal card."""
    img, d = base(title)
    d.rounded_rectangle([40, 122, W-40, H-36], 14, fill=CARD, outline=(40,70,100), width=2)
    for i, c in enumerate([(248,113,113),(251,191,36),(74,222,128)]):
        d.ellipse([64+i*30, 140, 82+i*30, 158], fill=c)
    d.text((170, 138), "off-chain CLI — real preprod transactions", font=FM(17), fill=GREY)
    lines = []
    for b in blocks:
        for raw in b.splitlines():
            if raw.startswith("[exit"): continue
            lines += wrap_mono(raw)
        lines.append("")
    while lines and not lines[-1]: lines.pop()
    size = 21 if len(lines) <= 17 else 18 if len(lines) <= 21 else 16
    lh = size + 7; y = 176
    for line in lines[:24]:
        d.text((64, y), line, font=FM(size, line.startswith("$")), fill=color_of(line))
        y += lh
    img.save(os.path.join(FRAMES, fname)); return fname

def card_frame(fname, big, lines, accent=TEAL):
    img = Image.new("RGB", (W, H), NAVY); d = ImageDraw.Draw(img)
    d.rectangle([0, H-14, W, H], fill=accent)
    y = 190
    for i, t in enumerate(big):
        f = F("b", 64 if i == 0 else 40)
        d.text(((W-d.textlength(t, font=f))/2, y), t, font=f, fill=WHITE if i == 0 else CYAN)
        y += 84 if i == 0 else 58
    y += 26
    for t in lines:
        f = F("", 26)
        d.text(((W-d.textlength(t, font=f))/2, y), t, font=f, fill=(205,220,235)); y += 40
    img.save(os.path.join(FRAMES, fname)); return fname

def frontend_frame():
    src = os.path.join(FRAMES, "frontend-raw.png")
    img, d = base("One screen, one minute", "KerjaEscrow dApp · frontend/index.html · preprod")
    if os.path.exists(src):
        shot = Image.open(src).convert("RGB")
        shot.thumbnail((W-96, H-170))
        img.paste(shot, ((W-shot.width)//2, 122))
        d.rectangle([(W-shot.width)//2, 122, (W+shot.width)//2, 122+shot.height], outline=TEAL, width=3)
    img.save(os.path.join(FRAMES, "frontend.png")); return "frontend.png"

# ---- segments: (frame, narration) ----
bal_before, bal_claim, bal_final = log("01-balances-before.log"), log("12-balances-after-claim.log"), log("21-balances-final.log")
setup = "\n".join([log("02-lock-b.log"), log("03-lock-c.log"), log("04-deliver-c.log")])
SEGS = [
 (card_frame("01-title.png", ["KerjaEscrow", "Freelance escrow on Cardano"],
             ["No middleman. No fee. Funds can never get stuck.", "Live demo on Cardano preprod"]),
  "KerjaEscrow. Freelance escrow on Cardano. No middleman, no fee."),
 (frontend_frame(),
  "Freelancers in Indonesia get paid late, or never. KerjaEscrow locks the payment on Cardano first. This is the one-screen app, live on preprod."),
 (terminal_frame("03-setup.png", "Setup: refund + pause escrows", [setup]),
  "Two more escrows are prepared first: ten A D A for the refund test, and five A D A, already delivered, for the pause test."),
 (terminal_frame("04-lock-a.png", "1 · Lock — client locks 50 ADA", [log("06-lock-a.log")]),
  "Now the main flow. The client locks fifty A D A for the freelancer. The beacon token is the escrow's unique I D."),
 (terminal_frame("05-locked.png", "Locked at the escrow script", [log("07-status-a-locked.log")]),
  "Fifty A D A is now locked at the escrow script. Only delivery can move it."),
 (terminal_frame("06-deliver.png", "2 · Deliver — freelancer signs", [log("08-deliver-a.log")]),
  "The freelancer finishes the work and marks it delivered, signing with their own wallet."),
 (terminal_frame("07-delivered.png", "Delivered — money has not moved", [log("09-status-a-delivered.log")]),
  "Delivered. But the money has not moved. Only the client can release it."),
 (terminal_frame("08-claim.png", "3 · Claim — client approves", [log("10-claim-a.log")]),
  "The client approves, and the freelancer claims. One transaction, the exact amount."),
 (terminal_frame("09-closed.png", "Closed — 50 ADA to the freelancer", [log("11-status-a-closed.log"), bal_claim]),
  "Claimed. Fifty A D A to the freelancer, nothing to a middleman."),
 (terminal_frame("10-refund.png", "4 · Refund — deadline passed", [log("13-status-b.log"), log("14-refund-b.log"), log("15-status-b-closed.log")]),
  "If the work never comes, the money refunds itself after the deadline. Ten A D A back to the client."),
 (terminal_frame("11-pause.png", "Emergency pause", [log("16-pause.log"), log("17-status-c-paused.log")]),
  "And if something goes wrong, the admin can pause claims."),
 (terminal_frame("12-rejected.png", "Claim rejected while paused", [log("18-claim-c-paused.log")]),
  "While paused, the claim is rejected. But a pause can never trap the money: the refund path ignores the pause flag."),
 (terminal_frame("13-unpause.png", "Unpaused — back to live", [log("19-unpause.log"), log("20-status-c-final.log"), bal_final]),
  "Unpaused, back to live. The delivered escrow is still claimable, and the final balances check out."),
 (card_frame("14-closing.png", ["That is KerjaEscrow", "Lock · Deliver · Claim · Refund"],
             ["Live on Cardano preprod — every transaction on Cardanoscan",
              "github.com/lembang78/kerja-escrow", "What's next: milestone escrows, Bahasa Indonesia UI, mainnet review"]),
  "That is KerjaEscrow. Lock, deliver, claim, refund. Live on Cardano preprod. Code at github dot com slash lembang78 slash kerja escrow."),
]

def run(cmd): subprocess.run(cmd, check=True, capture_output=True, text=True)
def dur(p): return float(subprocess.check_output(["ffprobe","-v","error","-show_entries","format=duration","-of","csv=p=0",p]))

from gtts import gTTS
parts, srt, t = [], [], 0.0
for i, (frame, text) in enumerate(SEGS):
    mp3 = f"{TMP}/seg{i:02d}.mp3"; gTTS(text, lang="en").save(mp3)
    d = dur(mp3) + 0.7; frames_n = int(d * 30)
    seg = f"{TMP}/seg{i:02d}.mp4"
    run(["ffmpeg","-y","-loop","1","-i",os.path.join(FRAMES,frame),"-i",mp3,
         "-filter_complex",
         f"[0:v]scale=1280:720,pad=1408:792:64:36:color=0x081220,zoompan=z='min(1+0.0009*on,1.09)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d={frames_n}:s=1280x720:fps=30[v];[1:a]apad[a]",
         "-map","[v]","-map","[a]","-t",f"{d:.2f}","-c:v","libx264","-pix_fmt","yuv420p","-r","30",
         "-c:a","aac","-ar","44100",seg])
    parts.append(seg)
    fmt = lambda s: f"{int(s//3600):02d}:{int(s//60)%60:02d}:{s%60:06.3f}".replace(".", ",")
    sub = text.replace("A D A", "ADA").replace("I D", "ID")
    srt.append(f"{i+1}\n{fmt(t)} --> {fmt(t+d-0.3)}\n{sub}\n"); t += d
    print(f"seg {i:02d} {frame} {d:.1f}s")

srt_path = os.path.join(HERE, "kerjaescrow-demo.srt")
open(srt_path, "w").write("\n".join(srt))
concat = f"{TMP}/concat.txt"
open(concat, "w").write("".join(f"file '{p}'\n" for p in parts))
joined = f"{TMP}/joined.mp4"
run(["ffmpeg","-y","-f","concat","-safe","0","-i",concat,"-c","copy",joined])
out = os.path.join(HERE, "kerjaescrow-demo.mp4")
style = "FontName=DejaVu Sans,FontSize=19,Bold=1,PrimaryColour=&HFFFFFF,OutlineColour=&H80000000,BorderStyle=1,Outline=2,Shadow=1,MarginV=26,Alignment=2"
run(["ffmpeg","-y","-i",joined,"-vf",f"subtitles={srt_path}:force_style='{style}'",
     "-c:v","libx264","-pix_fmt","yuv420p","-crf","20","-c:a","aac","-b:a","128k",
     "-movflags","+faststart",out])
print("OUT", out, f"{dur(out):.1f}s", os.path.getsize(out), "bytes")
