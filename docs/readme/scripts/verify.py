"""Check README media, case-sensitive links and local GitHub-style previews."""
import argparse
from datetime import date
from hashlib import sha256
from html.parser import HTMLParser
import json
from pathlib import Path
import re
import subprocess
from urllib.parse import unquote, urlsplit
from urllib.request import urlopen

from markdown_it import MarkdownIt
from PIL import Image

DOC = Path(__file__).resolve().parents[1]
ROOT = DOC.parents[1]
WORK = ROOT / ".readme-work"
CSS = "https://cdn.jsdelivr.net/npm/github-markdown-css@5.8.1/github-markdown.css"
CSS_SHA = "30d6a2994f02051441ecfb05af650c7373fa5fd5b82611d88fa9beab4572030d"
MD = MarkdownIt("commonmark").enable("table")


def check(ok, message):
    if not ok:
        raise ValueError(message)


class References(HTMLParser):
    def __init__(self, body):
        super().__init__()
        self.links, self.images = [], []
        self.feed(body)

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if tag == "a":
            self.links.append(attrs["href"])
        if tag == "img":
            check(attrs.get("alt", "").strip(), "Missing alt text")
            self.images.append(attrs["src"])


def headings(body):
    def slug(match):
        title = re.sub("<[^>]*>", "", match[2]).lower()
        key = re.sub(r"[^\w -]", "", title).replace(" ", "-")
        return f'<h{match[1]} id="{key}">{match[2]}</h{match[1]}>'
    return re.sub(r"<h([1-6])>(.*?)</h\1>", slug, body)


def local_target(doc, ref):
    url = urlsplit(ref)
    if url.scheme == "https":
        check(url.hostname and " " not in ref, f"Invalid URL: {ref}")
        return None
    check(not url.scheme and not url.netloc, f"Unexpected URL: {ref}")
    target = (doc.parent / unquote(url.path)).absolute() if url.path else doc
    check(target.resolve().is_relative_to(ROOT), f"Outside repository: {ref}")
    here = ROOT
    for part in target.relative_to(ROOT).parts:
        if part == "..":
            here = here.parent
            continue
        check(part in {item.name for item in here.iterdir()}, f"{doc.name}: path or case: {ref}")
        here /= part
    if url.fragment:
        rendered = headings(MD.render(here.read_text(encoding="utf-8")))
        check(f'id="{unquote(url.fragment)}"' in rendered, f"Missing anchor: {ref}")
    return here


def media(record):
    path = DOC / "manifest.json"
    manifest = json.loads(path.read_text(encoding="utf-8"))
    files = {p.name for p in (DOC / "assets").iterdir()}
    check(files == {a["file"] for a in manifest["assets"]}, "Check asset inventory")
    check(len(files) == len(manifest["assets"]), "Duplicate manifest entry")
    for a in manifest["assets"]:
        name = a["file"]
        p = DOC / "assets" / name
        check((DOC / a["source"]).is_file(), f"Missing source: {name}")
        with Image.open(p) as im:
            duration = 0
            samples = set()
            for i in range(im.n_frames):
                im.seek(i)
                im.load()
                duration += im.info.get("duration", 0)
                if im.format == "GIF":
                    samples.add(sha256(im.convert("RGB").tobytes()).digest())
            if im.format == "GIF":
                check(len(samples) > 1 and im.info.get("loop") == 0 and duration, f"Static GIF: {name}")
            facts = dict(width=im.width, height=im.height, bytes=p.stat().st_size,
                         frames=im.n_frames, duration_ms=duration, sha256=sha256(p.read_bytes()).hexdigest())
        if name in record:
            a.update(facts, date=date.today().isoformat(),
                     commit=subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=ROOT, text=True).strip())
        check(all(a.get(k) == v for k, v in facts.items()), f"Stale manifest: {name}")
        print(name, facts["bytes"], "bytes,", facts["frames"], "frames,", duration, "ms")
    if record:
        check(set(record) <= files, "Unknown filename passed to --record")
        path.write_text(json.dumps(manifest, indent=2, ensure_ascii=False) + "\n", encoding="utf-8", newline="\n")


def preview(body):
    from playwright.sync_api import sync_playwright

    WORK.mkdir(exist_ok=True)
    css = WORK / "github.css"
    if not css.exists():
        with urlopen(CSS, timeout=25) as res:
            data = res.read()
        check(sha256(data).hexdigest() == CSS_SHA, "Unexpected stylesheet")
        css.write_bytes(data)
    check(sha256(css.read_bytes()).hexdigest() == CSS_SHA, "Bad CSS cache")
    html = WORK / "preview.html"
    relative = re.sub(r'((?:src|href)=")(?!https:|#)', r"\1../", body)
    html.write_text(
        '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width">'
        '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'self\' \'unsafe-inline\'; img-src \'self\' data: file:">'
        '<title>Wolfari · README preview</title><link rel="stylesheet" href="github.css">'
        '<style>body{margin:0}article.markdown-body{max-width:912px;margin:0 auto;padding:32px}'
        '@media(max-width:760px){article.markdown-body{padding:16px}}'
        '@media(prefers-color-scheme:dark){body{background:#0d1117}}</style>'
        f'<article class="markdown-body">{relative}</article>', encoding="utf-8")
    # Local comparison panels need explicit themes even when the host OS disagrees.
    for mode in ("light", "dark"):
        fixed = html.read_text(encoding="utf-8").replace(
            '<link rel="stylesheet" href="github.css">',
            '<style>' + css.read_text(encoding="utf-8") + '</style>')
        fixed = re.sub(r"@media\s*\(prefers-color-scheme:\s*(light|dark)\)",
                       lambda m: "@media all" if m[1] == mode else "@media not all", fixed)
        (WORK / f"preview-{mode}.html").write_text(fixed, encoding="utf-8")
    with sync_playwright() as pw:
        browser = pw.chromium.launch()
        for width, height in ((1280, 960), (390, 844)):
            for theme in ("light", "dark"):
                page = browser.new_page(viewport=dict(width=width, height=height), color_scheme=theme)
                page.goto(html.as_uri())
                page.evaluate("document.fonts.ready")
                check(page.evaluate("Array.from(document.images).every(i => i.complete && i.naturalWidth)"),
                      "Broken image in preview")
                check(page.evaluate("document.documentElement.scrollWidth <= innerWidth"), "Page overflow")
                wide = page.evaluate("""() => [...document.querySelectorAll('table,pre')]
                    .filter(e => e.scrollWidth > e.clientWidth+1).map(e => e.tagName)""")
                stem = f"{theme}-{width}"
                print(stem, "internal scrollers:", wide)
                page.screenshot(path=WORK / f"{stem}.png", full_page=True)
                page.screenshot(path=WORK / f"{stem}-top.png")
                page.close()
        browser.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--record", nargs="+", default=[], metavar="FILE",
                        help="Stamp only the listed, freshly rebuilt asset filenames")
    parser.add_argument("--preview", action="store_true")
    args = parser.parse_args()
    media(args.record)
    total = 0
    external = set()
    for doc in [*sorted(DOC.glob("*.md")), ROOT / "README.md"]:
        body = headings(MD.render(doc.read_text(encoding="utf-8")))
        refs = References(body)
        for ref in refs.links + refs.images:
            if local_target(doc, ref) is None:
                external.add(ref)
            total += 1
    files = {f"docs/readme/assets/{p.name}" for p in (DOC / "assets").iterdir()}
    check(files <= set(refs.images + refs.links), "Media not referenced by README")
    check(set(refs.images) <= files, "Unexpected image source")
    size = sum((ROOT / src).stat().st_size for src in set(refs.images))
    print(total, "references,", len(external), "distinct external URLs (syntax only),", size, "inline bytes")
    if args.preview:
        preview(body)


if __name__ == "__main__":
    main()
