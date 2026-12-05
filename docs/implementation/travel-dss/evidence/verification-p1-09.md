# P1-09 · Foundation fixture and checker

Run FIX-P1-001, Windows/Node 24.19.0, verification branch at 48f2233 with the following new files, Master 1.0. Input manifest `scripts/dss/verification/fixtures/foundation.json` identifies TEST_FIXTURE-R1, TEST_FIXTURE-G1, fixture driving profile and boundary revision. All opening intervals, durations and route cells in that file are synthetic. Coordinates are illustrative inputs to injected lookups. Real coverage and self-host provider evidence belong to the data/route runs.

Each of 01/22/31/46/48/79 has a canonical place and a positive witness with a fixed anchor, two distinct occurrences at one museum, required reorder and unequal directional durations. The independent checker in witness.mjs accepts normalized complete schedules with explicit instants and directed route seconds. It checks occurrence-level accountability, stored fixed intervals, eligible opening windows, timing and travel. The fixture suite mutates valid witnesses to demonstrate detection of dropped/repeated occurrences, short transfers, moved anchors, unknown/missing roads/hours and split intervals. P2 will extend this foundation with production proposal adapters and exhaustive small-instance comparisons.

The same suite calls the actual dss-core build for all 25 policy categories and 10 exclusions, explicit/interval duration precedence, user and legacy preservation, null fetch failures and revision-pinned region fallback. Importing core is confined to the test harness. The witness checker has no production imports.

## Run

The following commands used an isolated output directory because the integration worktree was under development.

```powershell
../../../node_modules/.bin/tsc.cmd -p ../../../packages/dss-core/tsconfig.json --outDir .local/pin/core/dist
[IO.File]::WriteAllText((Join-Path $pwd '.local/pin/core/package.json'),'{"type":"commonjs"}')
$env:DSS_CORE_DIST=(Resolve-Path .local/pin/core/dist/index.js)
node --test scripts/dss/verification/foundation.test.mjs
```

After integration and workspace build, run `node --test scripts/dss/verification/foundation.test.mjs` without DSS_CORE_DIST. No Docker or network needed for this fixture check.

12 passed, zero failures/skips, exit 0. Source and test inputs were fingerprinted before compilation and after the test. Both dist JS hashes matched immediately before/after running.

| Input | SHA256 |
|---|---|
| packages/dss-core/src/index.ts | 1645b1e54cbc69392902d56430ab670b6a2962e0cfdd470d6e52c846a277612b |
| packages/dss-core/src/facts.ts | d3459c4d02c82e2c2d99105131f6d2348232590575a1ec54e6d3f6473a20d962 |
| packages/dss-core/tsconfig.json | e8383d61ccf0cfaee5c57234505e10932981ac18b5e9185a9dcfaaf04cf09112 |
| tsconfig.base.json | 894905251ad6b9b98004afadb4c4f4787f22e6c80cf85fd177c330a311ab2ca1 |
| foundation.test.mjs | 028c267550a4885684cedeed8b64bd9aad5dc40a9637bbadfc78b218e7fc18e3 |
| witness.mjs | b6b369d48c09c895087be2d5cad01315f2dd14e3c391cc5e33b5794dfea3985f |
| fixtures/foundation.json | e636df2d42232726785a19d7c77dbaeb8601d92b108a2b65d2e04479b0b9c63b |
| dist/facts.js | 40b883cc5b71c3cbe6acf681deffabb6f49a9045ab97e75dfad0b07541f838dd |
| dist/index.js | 3d1a0c6c8773f8748e7184f46b392305b6e60b4a5e7eb28feebb6145f95408c9 |

Fixture interpretation is local to this normalized checker. Polygon assignment, network/OSRM behavior, database CAS/rollback, source resume, real field extraction and service-boundary propagation require dedicated implementation evidence. LOCAL_ONLY.