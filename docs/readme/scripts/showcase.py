"""Build the technology strip and daily repository activity card without network access."""

import argparse
import base64
from collections import Counter
import csv
from datetime import date, datetime, timedelta, timezone
from io import BytesIO
from pathlib import Path
import subprocess

from PIL import Image
from playwright.sync_api import sync_playwright

DOC = Path(__file__).resolve().parents[1]
ROOT = DOC.parents[1]
SRC = DOC / "source"
DATA = SRC / "activity.csv"
ICT = timezone(timedelta(hours=7))
STACK = [
    ("NestJS", "nestjs"),
    ("TypeScript", "typescript"),
    ("Node.js", "nodejs"),
    ("PostgreSQL", "postgresql"),
    ("RabbitMQ", "rabbitmq"),
    ("Docker", "docker"),
]
FONT_DIR = ROOT.parent / "Wolfari-web-new" / "node_modules/@fontsource/be-vietnam-pro/files"


def git(*args):
    return subprocess.check_output(["git", *args], cwd=ROOT, text=True).strip()


def history(ref):
    if git("rev-parse", "--is-shallow-repository") != "false":
        raise ValueError("Refresh the chart in a full clone to avoid incomplete totals.")
    sha = git("rev-parse", "--verify", "--end-of-options", ref + "^{commit}")

    def local_day(timestamp):
        return datetime.fromtimestamp(int(timestamp), ICT).date()

    last = local_day(git("show", "-s", "--format=%ct", sha))
    counts = Counter(map(local_day, git("log", "--no-merges", "--format=%ct", sha).split()))
    days = [last - timedelta(days=i) for i in range(20, -1, -1)]
    print("Source revision:", sha)
    return [(day, counts[day]) for day in days]


def read_data():
    with DATA.open(encoding="utf-8", newline="") as f:
        rows = [(date.fromisoformat(r["date"]), int(r["commits"])) for r in csv.DictReader(f)]
    if len(rows) != 21 or any(n < 0 or day != rows[0][0] + timedelta(days=i)
                              for i, (day, n) in enumerate(rows)):
        raise ValueError("Expected 21 consecutive days of non-negative commit counts")
    return rows


def encoded(path):
    return base64.b64encode(path.read_bytes()).decode("ascii")


def setup(page, font_dir):
    icons = [(label, encoded(SRC / "icons" / (name + ".svg"))) for label, name in STACK]
    fonts = []
    if font_dir.is_dir():
        for weight in (600, 700):
            for subset in ("latin", "vietnamese"):
                font = font_dir / f"be-vietnam-pro-{subset}-{weight}-normal.woff2"
                fonts.append([weight, encoded(font)])
    else:
        print("Be Vietnam Pro unavailable, using the system sans-serif font.")
    page.evaluate("""async ([icons, fonts]) => {
        for (const [weight, data] of fonts) {
            const face = new FontFace("Be Vietnam Pro", "url(data:font/woff2;base64," + data + ")",
                                      {weight: String(weight)});
            document.fonts.add(await face.load());
        }
        window.logos = await Promise.all(icons.map(async ([label, data]) => {
            const image = new Image();
            image.src = "data:image/svg+xml;base64," + data;
            await image.decode();
            return {label, image};
        }));
    }""", [icons, fonts])


# All coordinates refer to a 1320 px artboard. The logo files are loaded as images,
# separate from one another and from this drawing context.
DRAW = r"""
({kind, frame, values, first, last, ticks}) => {
  const stack = kind === 'stack';
  const W = 1320, H = stack ? 184 : 486;
  const canvas = document.createElement("canvas");
  canvas.width = W; canvas.height = H;
  const c = canvas.getContext('2d');
  const tau = Math.PI * 2, {sin, cos, round, max, min, abs} = Math;
  const ink='#0f3a45', mint='#70e6c4', gold='#ffc654', white='#fbfaf7';
  function rect(x,y,w,h,r,fill,stroke,width=1) {
    c.beginPath(); c.roundRect(x,y,w,h,r);
    if (fill) {c.fillStyle=fill; c.fill();}
    if (stroke) {c.lineWidth=width; c.strokeStyle=stroke; c.stroke();}
  }
  function dot(x,y,r,fill,stroke,width=1) {
    c.beginPath(); c.arc(x,y,r,0,tau); c.fillStyle=fill; c.fill();
    if(stroke) {c.strokeStyle=stroke; c.lineWidth=width; c.stroke();}
  }
  function line(path, color, width, dash=[]) {
    c.beginPath(); c.strokeStyle=color; c.lineWidth=width; c.setLineDash(dash);
    for(const p of path) c.lineTo(...p);
    c.stroke(); c.setLineDash([]);
  }
  function text(label,x,y,size,color,weight=600,align='center',limit=Infinity) {
    c.font=weight+' '+size+'px "Be Vietnam Pro","Segoe UI",system-ui,sans-serif';
    c.textAlign=align; c.textBaseline='middle'; c.fillStyle=color;
    if (c.measureText(label).width>limit) throw Error(label+' exceeds available width');
    c.fillText(label,x,y);
  }
  function star(x,y,r,color) {
    c.save(); c.translate(x,y); c.scale(r*.83,r);
    c.beginPath(); c.moveTo(0,-1);
    for(let side=0;side<4;side++){
      c.quadraticCurveTo(.12,-.13,1,0); c.rotate(tau/4);
    }
    c.fillStyle=color; c.fill(); c.restore();
  }
  c.lineCap=c.lineJoin='round';
  rect(0,0,W,H,30,ink);
  if(stack) {
    const positions = logos.map((_,i)=>110+i*220);
    const tick = frame<0 ? 0 : frame/14;
    for (let i=0; i<5; i++) {
      const left=positions[i]+57, right=positions[i+1]-57;
      const track=new Path2D();
      const bow = i%2===0?-18:18;
      track.moveTo(left,77); track.quadraticCurveTo((left+right)/2,77+bow,right,77);
      c.lineWidth=2.5; c.strokeStyle='#62938f'; c.setLineDash([3,9]);
      c.stroke(track); c.setLineDash([]);
      const progress=tick-i;
      if(progress>=0 && progress<1) {
        for(let j=4;j>=0;j--){
          const q=progress-.069*j;
          if(q<0)continue;
          dot(left+(right-left)*q,77+2*bow*q*(1-q),6-j,gold);
        }
      }
    }
    logos.forEach(({image,label},i) => {
      const phase = Math.min(abs(i-tick),6-abs(i-tick));
      const pulse = phase<1 ? (1+cos(phase*Math.PI))/2 : 0;
      const x=positions[i], y=77-6*pulse, extent=84+7*pulse;
      if(pulse>.02) {
        c.globalAlpha=pulse;
        rect(x-extent/2-6,y-extent/2-6,extent+12,extent+12,25,null,gold,3);
        star(x+65,y-32,15*pulse,gold);star(x-63,y+27,9*pulse,mint);
        star(x+78,y-18,6*pulse,white); c.globalAlpha=1;
      }
      rect(x-extent/2,y-extent/2,extent,extent,20,white);
      const s=round(57+6*pulse);
      c.drawImage(image,round(x-s/2),round(y-s/2),s,s);
      text(label,x,148,27,white,700,'center',207);
    });
  } else {
    const total=values.reduce((a,b)=>a+b,0);
    const active=values.filter(n=>n>0).length;
    const high=max(...values);
    const step=max(1,Math.ceil(high/3)), top=3*step;
    const start=91, end=W-76, dx=(end-start)/(values.length-1);
    const bottom=345, height=197;
    const points=values.map((v,i)=>[start+i*dx,bottom-height*v/top]);
    const day=frame<0 ? values.indexOf(high) : Math.floor(frame/6);
    const beat=frame<0 ? 1 : (1-cos((frame%6)*tau/6))/2;
    // The complete line is always visible. Only the inspection marker moves.
    const [cx,cy]=points[day];
    const brandX=64;
    line([[brandX,43],[brandX,78]],mint,4);
    const branch=new Path2D('M64 71 C64 56 95 72 95 45');
    c.strokeStyle=mint; c.lineWidth=4; c.stroke(branch);
    for(const [x,y] of [[64,42],[64,79],[95,42]])dot(x,y,6,ink,mint,4);
    text(total+(total===1?' commit':' commits'),123,61,42,white,700,'left',365);
    text(active+(active===1?' active day':' active days'),509,63,27,'#bce3d9',600,'left',361);
    text(first+'  –  '+last,W-48,63,25,white,600,'right',398);
    for(let i=0;i<=3;i++){
      const y=bottom-i*height/3;
      line([[start,y],[end,y]],'#39636b',1.5,i?[4,8]:[]);
      text(String(i*step),start-27,y,22,'#bfdbd8',600,'right',65);
    }
    const area=c.createLinearGradient(0,bottom-height,0,bottom);
    area.addColorStop(0,'#27877b');area.addColorStop(1,'#12505a');
    c.beginPath();c.moveTo(start,bottom);
    points.forEach(p=>c.lineTo(...p));
    c.lineTo(end,bottom);c.closePath();c.fillStyle=area;c.fill();
    line(points,mint,5);
    line([[cx,cy],[cx,385]],gold,2.5,[4,6]);
    points.forEach(([x,y],i)=>{
      dot(x,y,6,ink,mint,3);
      const v=values[i];
      const tone=v===0?'#315963':v<=2?'#286f70':v<=5?'#23967e':v<=10?'#3bc59e':'#91f1c8';
      rect(x-22,380,44,26,6,tone,day===i?gold:null,3);
      if (i%4===0) {
        text(ticks[i],x,445,23,'#d3eae6');
      }
    });
    // One exact daily count is read out at a time, with a soft, local pulse.
    c.globalAlpha=.19+.13*beat;dot(cx,cy,15+6*beat,gold);c.globalAlpha=1;
    dot(cx,cy,8,gold,ink,3);
    rect(cx-29,cy-58,58,38,14,gold);
    text(String(values[day]),cx,cy-38,24,ink,700,'center',55);
  }
  return canvas.toDataURL('image/png').split(',')[1];
}
"""


def render(page, kind, rows, out):
    months = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split()
    ticks = [f"{d.day} {months[d.month - 1]}" for d, _ in rows]
    start, end = rows[0][0], rows[-1][0]
    first = ticks[0] if start.year == end.year else f"{ticks[0]} {start.year}"
    params = dict(kind=kind, values=[n for _, n in rows], ticks=ticks,
                  first=first, last=f"{ticks[-1]} {end.year}")

    def frame(i):
        raw = page.evaluate(DRAW, dict(params, frame=i))
        return Image.open(BytesIO(base64.b64decode(raw))).convert("RGBA")

    poster = frame(-1)
    poster.save(out / (kind + ".png"), optimize=True)
    count = 84 if kind == "stack" else len(rows) * 6
    palette = poster.convert("RGB").quantize(colors=255, dither=Image.Dither.NONE)
    corners = poster.getchannel("A").point(lambda a: 255 if a < 128 else 0)
    frames = []
    for index in range(count):
        rgb = frame(index).convert("RGB")
        current = rgb.quantize(palette=palette, dither=Image.Dither.NONE)
        current.paste(255, mask=corners)
        frames.append(current)
    path = out / (kind + ".gif")
    frames[0].save(path, save_all=True, append_images=frames[1:], duration=80 if kind == "stack" else 100,
                   loop=0, transparency=255, disposal=1, optimize=True)
    print(path.name, path.stat().st_size, "bytes")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--ref", help="Replace activity.csv with 21 days ending on this commit's date")
    parser.add_argument("--check-history", help="Compare the saved daily counts with a Git revision")
    parser.add_argument("--font-dir", type=Path, default=FONT_DIR)
    parser.add_argument("--out", type=Path, default=DOC / "assets")
    args = parser.parse_args()
    if args.check_history:
        if read_data() != history(args.check_history):
            raise ValueError("Daily totals differ from the selected revision.")
        print("All 21 daily totals match.")
        return
    if args.ref:
        rows = history(args.ref)
        with DATA.open("w", encoding="utf-8", newline="") as f:
            writer = csv.writer(f, lineterminator="\n")
            writer.writerow(["date", "commits"])
            writer.writerows(rows)
    rows = read_data()
    print(rows[0][0], rows[-1][0], sum(n for _, n in rows), "non-merge commits")
    args.out.mkdir(parents=True, exist_ok=True)
    with sync_playwright() as pw:
        browser = pw.chromium.launch()
        page = browser.new_page(offline=True)
        setup(page, args.font_dir)
        for kind in ("stack", "activity"):
            render(page, kind, rows, args.out)
        browser.close()


if __name__ == "__main__":
    main()
