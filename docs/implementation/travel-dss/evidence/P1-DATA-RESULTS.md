# P1-04 and P1-05 file-stage evidence

Run DATA-20261205-04 on Windows, Node 24.19.0, DuckDB 1.5.6. Code commits 4af71c6 and 522c7f5 on task/dss-data. Source hashes were measured before scan and after export. The worker-local @wolfari/dss-core was built from the integrator's frozen TypeScript source; the manifest pins its executable index.js. Receipt, source revision, hashes and outputs are in [P1-DATA-MANIFEST.json](P1-DATA-MANIFEST.json). Run and recovery commands are in [P1-DATA-RUNBOOK.md](P1-DATA-RUNBOOK.md).

| Scope code | Canonical rows | OSM-supported access hours | Attempted, absent | Parse failed | Not fetched |
|---|---:|---:|---:|---:|---:|
| 01 | 247807 | 1381 | 10460 | 137 | 235829 |
| 22 | 19753 | 38 | 601 | 7 | 19107 |
| 31 | 43325 | 122 | 1715 | 18 | 41470 |
| 46 | 20166 | 245 | 1558 | 12 | 18351 |
| 48 | 75109 | 767 | 5735 | 62 | 68545 |
| 79 | 345851 | 1755 | 15710 | 140 | 328246 |

Source denominators: 2288379 Overture rows, 95207 eligible typed OSM POI records from an offline whole-extract scan, and 49 Golden records. Each has one disposition. 40427 OSM rows supply new canonical records; 36 match existing Golden typed IDs. 329 OSM objects have unusable/unresolved coordinates. 5274 possible cross-source duplicates retain separate keys. Actual catalog includes 4 permanently closed rows hidden from discovery, 5 temporarily closed rows with source status, 9955 pile-up coordinates flagged at record level, and 49 records with source-provided visit duration. Other durations can use the separate policy at preview. SOURCE_SUPPORTED reports source evidence. PBF fetch time cannot be reconstructed from the archive and remains null.

`node scripts/poi/dss-inspect.mjs .local/dss/artifacts/data/run-04` passed independent read-only assertions on all published output file byte hashes and row counts, one canonical key, one disposition per source ID, complete mapping links, coordinate/scope/fact projection, lifecycle and stored hours structure. Manifest SHA256 before/after was 631e6251a7625d84a7a376cfa54033b5c4a4714234ca276a0f04c8dca0099a6a. Inspector SHA256 d41b567a289dc0c6de491adbdf81d380c966e67c2d6a5553297492dbe401b964 and core build index 3d1a0c6c8773f8748e7184f46b392305b6e60b4a5e7eb28feebb6145f95408c9 were stable throughout. Coverage SHA256 04a2b1d38fe431c2fb9a47e795c93ef4f23a764ea8c0984127a1ef65f2eace29. Detailed coverage, including region × source × category, lives beside the manifest. None of these file checks establishes target DB activation.

`node --test scripts/poi/dss-data.test.mjs` passed four tests, including empty vs continuous hours, split and overnight intervals, unparsed exceptions, exact-entity structured hours and conflicting sources. Before/after test input hashes were identical. In order, test file b3e31f4c969f60abf65d8ffbf2cdb1ca66430c72c5c6529901451bd5c68dfd0c, parser 8690b96fb8509c08448f11af4b5a9f4e28ceb59c80d0529ea3f7cbbf7c31556a, jobs eb982128c45e7823873a7d7a6f227fd3941945d7e07bde63cc19b268da321a6f and registry da9fb2732060a1070f5540d03c7dd8736f1299b94b3ec9b759499dcfc9ff329d.

The real registry job made eight public-page attempts. Hanoi, Danang, Ho Chi Minh City, Hai Phong and one Quang Ninh portal responded successfully. Hue and the second Quang Ninh portal returned HTTP 302. The Cham Museum operator page was read, and no qualifying exact-entity hours were available in its structured data. The job retained the outcomes, with zero synthetic official hours. Replaying resume returned the same receipt SHA256 2e7aafd122d97b40b9df5ecdef66870b04b9132e262850ee9ed48c84685c7f07. Only OSM hours supported by the grammar were promoted into this release. Other operator websites lack registry mappings in this release and retain their field status.

Earlier isolated attempts run-01/02/03 failed before publication (SQL aliases in Overture or polygon assignment). Their stage files have no completed manifest. Run-04 is the sole candidate intake revision. All files and commits are LOCAL_ONLY.
