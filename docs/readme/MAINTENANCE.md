# Rebuilding the Backend illustrations

[README](../../README.md) · [Architecture sources and checks](ARCHITECTURE.md) · [Media manifest](manifest.json)

## Design and credits

On December 19, 2026, the public [Wolfari site](https://wolfari.thepiece.io.vn/) showed a light background, a Fraunces headline over the bay and Be Vietnam Pro for interface text. At 1440 × 900 and 390 × 844, the logo and colors matched Web revision `2a15e1b`. We compared a bay photograph with a flight path against an illustration of a boat in the bay. The illustrated version keeps the repository name legible at small sizes and echoes the rounded shapes in the architecture diagram. The boat, birds, clouds and ripples move gently. Service names stay fixed in the diagram.

- The [bay scene](source/hero-bay.svg) is original artwork. The [logo and role label](source/hero-lockup.png) combine `public/brand/wolfari-mark.png` and `wolfari-wordmark.png` from [Wolfari-web-new](https://github.com/Wolfari-Labs/Wolfari-web-new) at `2a15e1bd98736be4c9622f6ede52800fb7c56b12` with “Backend” in Fraunces 400 italic. Fraunces and Be Vietnam Pro come from Fontsource 5.3.0 under the SIL Open Font License 1.1. The repository includes only the rendered lettering.
- The palette comes from `src/styles/index.css` in Web. It uses ink `#0f3a45`, teal `#0c7560`, off-white `#fbfaf7`, cream `#f8f3e7`, coral `#e2603f` and gold `#f4b740`. Solid and dashed lines distinguish the two communication patterns even without color.
- [Immich](https://github.com/immich-app/immich) and [Hoppscotch](https://github.com/hoppscotch/hoppscotch) inspired the placement of the main visual and documentation links near the top. [readme-mark](https://github.com/SylphxAI/readme-mark), [SVG Animation Studio](https://github.com/ChanMeng666/chanmeng-svg-animation-studio) and [svg-animations](https://github.com/Tryboy869/svg-animations) informed the subtle background motion and short, distinct steps in the event flow. We used no code, artwork, themes or hosted image generators from those projects.
- [Capsule Render](https://github.com/kyechan99/capsule-render) inspired the wide banner format. The plane from `src/components/brand/logo.tsx` in Web traces a gold path as eight glints appear in sequence. The Wolfari name stays still. The technology strip follows the compact layout of [Skill Icons](https://github.com/tandpfun/skill-icons) and uses [six Devicon logos with their license](ICONS.md). A gold outline highlights each logo in turn.
- [GitHub Readme Activity Graph](https://github.com/Ashutosh00710/github-readme-activity-graph) inspired the daily activity chart. It uses this repository’s full history to count commits over the selected period. A gold marker moves through the daily values while the full line stays visible. All artwork renders locally, independently of hosted widgets or personal accounts.
- The static diagram and animated flow keep the same layout across steps. [Mermaid](https://docs.github.com/en/get-started/writing-on-github/working-with-advanced-formatting/creating-diagrams) works well for text-based diagrams and [VHS](https://github.com/charmbracelet/vhs) for command-line demos. To show one event moving between services, the README uses local [PNG and GIF files](https://docs.github.com/en/repositories/working-with-files/using-files/working-with-non-code-files). This avoids relying on animated SVG playback on GitHub.

## Environment and commands

Run the commands from the Backend repository root with Python 3.13. On a new machine, create a virtual environment with `python -m venv .readme-work/venv`. Activate it with `.\.readme-work\venv\Scripts\Activate.ps1` in PowerShell or `source .readme-work/venv/bin/activate` in Bash. Install the versions used for the original render.

```sh
python -m pip install Pillow==12.3.0 playwright==1.62.0 markdown-it-py==4.2.0
python -m playwright install chromium
```

These three commands rebuild all nine files in `assets/` without calling an API, starting a service or connecting to a database.

```sh
python docs/readme/scripts/hero.py
python docs/readme/scripts/architecture.py
python docs/readme/scripts/showcase.py
```

[hero.py](scripts/hero.py) uses the bundled logo. Add `--refresh-brand ../Wolfari-web-new` only to regenerate it from a Web checkout with its dependencies installed. [architecture.py](scripts/architecture.py) can use system fonts when the Web checkout is unavailable. Follow the [font and diagram instructions](ARCHITECTURE.md) to match the original type.

## Technology logos and contribution log

[showcase.py](scripts/showcase.py) builds a GIF and a PNG for each panel from the local SVGs and [daily counts](source/activity.csv). It looks for Be Vietnam Pro in a sibling Web checkout. To use a separate installation, point `--font-dir` to the Fontsource package’s `files` directory. The system font fallback can change text widths.

To check all 21 days against Git, run `python docs/readme/scripts/showcase.py --check-history d2013fe` in a full clone. The chart counts non-merge commits by committer date in UTC+7. The last day is the selected revision’s committer date. The five shades represent 0, 1–2, 3–5, 6–10 and 11 or more commits. The GIF takes 12.6 seconds to cover the series. The PNG highlights the first day with the highest count.

The chart is a manual snapshot. To refresh it, run `python docs/readme/scripts/showcase.py --ref HEAD`. This replaces the CSV and rebuilds both pairs of images. Check the new totals with `--check-history HEAD`. Update the date range, commit total, active days, peak and revision in the README. In the manifest, update `history_revision` and the date range in `data` for both `activity` entries. If you only rebuilt these two panels, record them with the following command.

```sh
python docs/readme/scripts/verify.py --record stack.gif stack.png activity.gif activity.png
```

## Verify and preview

Inspect each PNG at full size and at phone width. Watch each GIF through a complete loop. Check service names, step order, English labels and the transition back to the first frame. When behavior changes, update the artwork, description and evidence table together. Keep real user data, administrative terminal screenshots and account details out of the illustrations.

Use `--record` only for files you just generated and reviewed. After rebuilding the entire set, run both commands in order.

```sh
python docs/readme/scripts/verify.py --record hero.gif hero.png architecture.png contribution-flow.gif contribution-flow.png stack.gif stack.png activity.gif activity.png
python docs/readme/scripts/verify.py --preview
```

[The verifier](scripts/verify.py) records the generation date, current source revision, dimensions, byte count, SHA-256, frame count and duration in the manifest. Paths in `source` are relative to `docs/readme/`. When a scenario changes, update the descriptions and paths in the manifest. Without arguments, the verifier checks files, case-sensitive relative links, anchors and frame decoding offline.

On first use, `--preview` downloads [github-markdown-css 5.8.1](https://github.com/sindresorhus/github-markdown-css) and verifies its SHA-256. Repository content stays local. Inspect `.readme-work/preview.html` and the light and dark screenshots at 1280 and 390 px. Each GIF has a link to a still image because the README has no pause button. A local preview cannot verify [GitHub’s rendering pipeline](https://github.com/github/markup).
