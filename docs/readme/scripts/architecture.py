"""Render Wolfari's architecture and the successful contribution-notice path offline."""

import argparse
import base64
from io import BytesIO
from pathlib import Path

from PIL import Image, ImageChops
from playwright.sync_api import sync_playwright

HERE = Path(__file__).resolve().parents[1]
WEB_FONT = HERE.parents[2] / "Wolfari-web-new/node_modules/@fontsource/be-vietnam-pro/files"
FPS = 10
FRAMES_PER_STEP = 24
STEPS = 5

# All positions use a 1120-unit canvas. No application, network or database is used.
DRAW = r"""
({kind, step, progress, scale}) => {
  const canvas = document.createElement("canvas");
  const W = 1120, H = kind === "map" ? 698 : 552;
  canvas.width = W * scale; canvas.height = H * scale;
  const c = canvas.getContext("2d");
  c.scale(scale, scale);
  c.lineJoin = c.lineCap = "round";
  const ink = "#0f3a45", teal = "#0c7560", pine = "#095e4d", mint = "#e1f2ec",
        paper = "#fbfaf7", white = "#ffffff", edge = "#d8e1db", gray = "#52686b",
        gold = "#f4b740", coral = "#e2603f", rust = "#9c3519", peach = "#fde8e1";
  function box(x,y,w,h,r,fill,stroke,width=2) {
    c.beginPath(); c.roundRect(x,y,w,h,r);
    if (fill) { c.fillStyle=fill; c.fill(); }
    if (stroke) { c.strokeStyle=stroke; c.lineWidth=width; c.stroke(); }
  }
  function dot(x,y,r,color) {
    c.beginPath(); c.arc(x,y,r,0,2*Math.PI); c.fillStyle=color; c.fill();
  }
  function txt(s,x,y,size,color=ink,weight=700,align="left",limit=Infinity) {
    c.font=weight+' '+size+'px "Be Vietnam Pro", "Segoe UI", system-ui, sans-serif';
    c.fillStyle=color; c.textBaseline="middle"; c.textAlign=align;
    const w=c.measureText(s).width;
    if (w>limit || (align==="left" ? x+w : x+w/2)>W-12) throw Error(s+" is too wide: "+w);
    c.fillText(s,x,y+1);
  }
  function stroke(d, color, width=3, dashed=false) {
    c.lineWidth=width; c.strokeStyle=color; c.setLineDash(dashed?[8,10]:[]);
    c.stroke(new Path2D(d)); c.setLineDash([]);
  }
  function arrow(x,y,xx,yy,async=false) {
    const color=async?coral:teal, a=Math.atan2(yy-y,xx-x);
    stroke("M"+x+" "+y+"L"+xx+" "+yy,color,3.5,async);
    c.save(); c.translate(xx,yy); c.rotate(a); stroke("M-10 -7L0 0 -10 7",color,3.5); c.restore();
  }
  // Original diagram symbols. The app itself is never drawn or emulated here.
  function icon(type,x,y,color,scale=1) {
    const paths = {
      person:"M0 -3a7 7 0 1 0 0 -14a7 7 0 1 0 0 14 M-14 15v-3Q-14 2 0 2T14 12v3Z",
      trip:"M-12 -9H12Q16 -9 16 -5V11Q16 15 12 15H-12Q-16 15 -16 11V-5Q-16 -9 -12 -9 M-6 -9V-15H6V-9 M-8 -9V15 M8 -9V15",
      travel:"M0 16a16 16 0 1 1 0 -32a16 16 0 1 1 0 32 M7 -8L3 3 -7 8 -3 -3Z",
      wallet:"M14 -9H-12Q-16 -9 -16 -5V11Q-16 15 -12 15H14V5 M-15 -8L9 -16V-10 M17 -4H6Q1 1 6 6H17Z",
      bell:"M-14 9Q-10 4 -10 -3A10 10 0 0 1 10 -3Q10 4 14 9Z M-4 14Q0 18 4 14 M0 -13V-16",
      db:"M-14 -10a14 5 0 1 0 28 0a14 5 0 1 0 -28 0 M-14 -10V10a14 5 0 1 0 28 0V-10 M-14 0a14 5 0 1 0 28 0",
      gateway:"M-15 -4H-7V4H-15Z M7 -15H15V-7H7Z M7 7H15V15H7Z M-7 0H0V-11H7 M0 0V11H7",
      web:"M-15 -12H15V8H-15Z M-7 15H7 M0 8V15 M-15 -5H15",
      mq:"M-15 -14H15V-4H-15Z M-15 4H15V14H-15Z M-9 -9H-7 M-9 9H-7",
      inbox:"M-16 3L-10 -13H10L16 3V13H-16Z M-16 3H-6Q0 13 6 3H16",
    };
    c.save(); c.translate(x,y); c.scale(scale,scale); stroke(paths[type],color,3); c.restore();
  }
  box(1,1,W-2,H-2,32,paper,edge);
  for(let x=20;x<W-14;x+=24)for(let y=20;y<H-14;y+=24)dot(x,y,1.1,"#e8e8de");
  if(kind==="map") {
    const services = [
      ["person","Identity","identity_db"], ["trip","Trip Workspace","trip_db"],
      ["travel","Travel Intelligence","travel_db"], ["wallet","Finance","finance_db"],
      ["bell","Automation","automation_db"]
    ];
    arrow(36,45,83,45); txt("Synchronous",100,45,22,pine);
    txt("Service",398,45,22,gray); txt("PostgreSQL",827,45,22,gray);
    box(32,84,262,84,22,white,edge);
    txt("Web · Mobile",163,126,30,ink,700,"center",240);
    arrow(163,168,163,253); box(65,189,196,40,16,paper);
    txt("REST   /api/v1",163,209,22,teal,700,"center");
    box(32,262,262,124,24,ink);
    txt("API Gateway",163,303,31,white,700,"center",246);
    txt("HTTP · gRPC",163,349,23,"#b4ebdc",500,"center");
    stroke("M294 324H345 M345 324V150Q345 126 369 126H380 M345 324V498Q345 522 369 522H380",teal,3.5);
    box(32,451,262,112,22,"#f3f1ec","#dddacf");
    txt("Export Worker",163,487,27,ink,700,"center",243);
    txt("Scaffold only",163,528,22,gray,500,"center",242);
    services.forEach(([symbol,name,db],i)=>{
      const y=126+99*i;
      arrow(i===0||i===4?373:345,y,386,y);
      if (i>0&&i<4) {dot(345,y,6,teal); dot(345,y,2.5,white);}
      box(398,y-42,690,84,21,white,edge);
      box(414,y-27,54,54,17,mint); icon(symbol,441,y,pine,.92);
      txt(name,487,y,28,ink,700,"left",324);
      stroke("M799 "+(y-21)+"v42",edge,2);
      icon("db",840,y,teal,.82); txt(db,871,y,23,pine,500,"left",204);
    });
    box(32,592,1056,76,22,"#fdf0e8");
    arrow(54,630,106,630,true); txt("Asynchronous",122,630,22,rust);
    txt("Finance",389,630,26,ink,700,"center");
    arrow(462,630,557,630,true);
    txt("RabbitMQ",652,630,26,rust,700,"center");
    arrow(746,630,844,630,true);
    txt("Automation",961,630,26,ink,700,"center");
  } else {
    const titles = ["The trip owner requests contributions.",
      "Finance saves the request and event together.",
      "The outbox publisher sends the event to RabbitMQ.",
      "Automation checks who is still eligible.",
      "Eligible members get an in-app notification."];
    const nodes = [
      [179,198,"web","Web","Trip owner"],
      [560,198,"gateway","API Gateway","Session check"],
      [941,198,"wallet","Finance","Request + outbox"],
      [941,394,"mq","RabbitMQ","ContributionRequested"],
      [560,394,"bell","Automation","Finance · Identity"],
      [179,394,"inbox","Inbox","In-app notification"]
    ];
    const edges=[[319,198,417,198],[700,198,798,198],[941,271,941,317],
                 [801,394,703,394],[420,394,322,394]];
    const still=step<0;
    box(27,24,1066,79,22,ink);
    if(still){
      txt("From a contribution request to an in-app notification",560,64,33,white,700,"center");
    }else{
      txt("0"+(step+1)+" / 05",60,64,25,"#f7cc73");
      stroke("M185 45V83","#3c646c",2);
      txt(titles[step],215,64,30,white,700,"left",855);
    }
    edges.forEach(([x,y,X,Y],i)=>arrow(x,y,X,Y,i===2||i===3));
    nodes.forEach(([x,y,symbol,name,role],i)=>{
      const active=i===step+1&&!still;
      const event=i===3;
      const color=event?coral:teal;
      box(x-133,y-66,266,132,22,active?(event?peach:mint):white,active?color:edge,active?3:2);
      icon(symbol,x,y-36,event?rust:teal,.82);
      txt(name,x,y+3,27,ink,700,"center",249);
      txt(role,x,y+39,i===3?19:21,gray,500,"center",251);
    });
    if(!still){
      const [x,y,X,Y]=edges[step];
      const amount=Math.min(1,progress*1.55), t=amount*amount*(3-2*amount);
      const len=Math.hypot(X-x,Y-y);
      const a=x+(X-x)*t*(1-18/len), b=y+(Y-y)*t*(1-18/len);
      const color=(step===2||step===3)?coral:teal;
      dot(a,b,12,white); dot(a,b,9,color); dot(a,b,4,gold);
    }
    arrow(169,505,227,505); txt("API call or database write",244,505,21,pine);
    arrow(610,505,668,505,true); txt("Asynchronous event",685,505,21,rust);
  }
  return canvas.toDataURL("image/png").split(",")[1];
}
"""


def load_fonts(page, root):
    if not root.is_dir():
        print("Be Vietnam Pro unavailable, falling back to system sans-serif.")
        return
    for weight in (500, 700):
        for subset in ("vietnamese", "latin"):
            file = root / f"be-vietnam-pro-{subset}-{weight}-normal.woff2"
            page.evaluate(
                """async ([weight, data]) => {
                  const face = new FontFace("Be Vietnam Pro", "url(data:font/woff2;base64,"+data+")",
                    {weight: String(weight)});
                  document.fonts.add(await face.load());
                }""",
                [weight, base64.b64encode(file.read_bytes()).decode()],
            )


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--font-dir", type=Path, default=WEB_FONT)
    parser.add_argument("--out", type=Path, default=HERE / "assets")
    args = parser.parse_args()
    args.out.mkdir(parents=True, exist_ok=True)
    with sync_playwright() as pw:
        browser = pw.chromium.launch()
        page = browser.new_page(offline=True)

        def frame(kind="flow", step=-1, progress=0, scale=1):
            data = page.evaluate(DRAW, dict(kind=kind, step=step, progress=progress, scale=scale))
            return Image.open(BytesIO(base64.b64decode(data)))

        load_fonts(page, args.font_dir)
        for kind, name in (("map", "architecture"), ("flow", "contribution-flow")):
            poster = frame(kind, scale=2)
            poster.save(args.out / (name + ".png"), optimize=True)
        # One palette for all scene changes keeps antialiasing stable across the loop.
        samples = Image.new("RGB", (1120, 552 * STEPS), "#fbfaf7")
        for i in range(STEPS):
            sample = frame(step=i)
            samples.paste(sample, (0, 552 * i), sample)
        palette = samples.quantize(colors=255, dither=Image.Dither.NONE)
        frames, durations = [], []
        for step in range(STEPS):
            for index in range(FRAMES_PER_STEP):
                rgba = frame(step=step, progress=index / (FRAMES_PER_STEP - 1))
                rgb = Image.new("RGB", rgba.size, "#fbfaf7")
                rgb.paste(rgba, mask=rgba.getchannel("A"))
                current = rgb.quantize(palette=palette, dither=Image.Dither.NONE)
                # Palette entry 255 is reserved for the outer rounded corners.
                current.paste(255, mask=rgba.getchannel("A").point(lambda a: 255 if a < 128 else 0))
                if frames and not ImageChops.difference(frames[-1], current).getbbox():
                    durations[-1] += 1000 // FPS
                else:
                    frames.append(current)
                    durations.append(1000 // FPS)
        browser.close()
    path = args.out / "contribution-flow.gif"
    frames[0].save(path, save_all=True, append_images=frames[1:], duration=durations,
                   loop=0, optimize=False, disposal=1, transparency=255)
    with Image.open(path) as result:
        elapsed = 0
        for i in range(result.n_frames):
            result.seek(i)
            result.load()
            elapsed += result.info["duration"]
        assert result.info["loop"] == 0 and elapsed == STEPS * FRAMES_PER_STEP * 1000 // FPS
        print(f"{path.name}: {result.n_frames} frames / {elapsed} ms / {path.stat().st_size} bytes")


if __name__ == "__main__":
    main()
