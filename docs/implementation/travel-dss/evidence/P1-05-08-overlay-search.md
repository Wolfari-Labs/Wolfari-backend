# P1-05 official hours and P1-08 scoped discovery

## P1-05 verification

Implementation 01f3ebc, Windows, Node 24.19.0, DuckDB 1.5.6. Eight tests passed with `node --test scripts/poi/dss-data.test.mjs scripts/poi/dss-hours-overlay.test.mjs`. The fixtures exercise positive weekly hours, exact dated closures, shorter holiday hours, conflicting source claims, wrong entity/province, stale fields, and catalog plus evidence-ledger writes. The frozen public-source receipt and real Parquet files were read independently of the DuckDB fixture. Fingerprint across 14 source, executable, test and data files before/after was `a14b3a48cf021f841068a2764f6cdc8324295faacf73dd437cabce0816780a37`.

| Real input | Observed result |
|---|---|
| Frozen official jobs, report SHA256 `2e7aafd122d97b40b9df5ecdef66870b04b9132e262850ee9ed48c84685c7f07` | 8 receipts, 0 qualifying positive claims, 0 effective catalog updates |
| Pinned run-04 field evidence | 376 OSM rows with unparsed hours, representing 234 distinct raw strings |
| Intake revision `6a04287359b8203b162b708c176df7ee30e4935c2b5c2ebc9db2ca5684071296` | Existing local candidate and source timestamps retained |

New pinned intakes may accept the exact-identity operator overlay with an explicit SHA and UTC as-of instant. Unresolved OSM holiday calendars retain PARSE_FAILED and raw evidence. The positive dated-exception result comes from a fixture. The original public source run produced no qualifying official hours. Full ingest was not repeated. See [the intake runbook](P1-DATA-RUNBOOK.md).

## P1-08 PostgreSQL acceptance

The executable search implementation was built from cda6cd8 with the verified boundary helper from 929e7e8. The earlier Travel unit run passed 40/40 assertions and TypeScript no-emit. Aggregate input digest before/after that run was `4ef2a9ab536e4f0f512e53f7d1dca3d96a36dabae290df6ce1494bdfb88949d8` over 144 files.

The [scoped search smoke](P1-08-scope-smoke.mjs) executed bbox, nearby and text searches for all six province codes against the complete candidate `bd86c923-b63b-4d2f-89f8-7d350a05b483` on isolated PG17 at `127.0.0.1:35432/travel_db`. Each query bound its requested region, returned at least one real POI, returned only that region, and read the intended snapshot. A temporary table presented this candidate as active inside one connection. ROLLBACK removed the temporary projection. The public candidate was inactive before and after.

Run after building Travel from the integration tree:

```powershell
node --env-file=.local/dss/pg17/connections.env docs/implementation/travel-dss/evidence/P1-08-scope-smoke.mjs bd86c923-b63b-4d2f-89f8-7d350a05b483
```

| Region | Bbox hits | Nearby hits | Text hits |
|---|---:|---:|---:|
| 01 | 3 | 3 | 3 |
| 22 | 3 | 3 | 2 |
| 31 | 3 | 3 | 2 |
| 46 | 3 | 3 | 3 |
| 48 | 3 | 3 | 2 |
| 79 | 3 | 3 | 1 |

Final smoke passed 18/18 queries with 49 returned hits and a limit of three per query. The test samples an eligible candidate record in each region, so exact text hit counts can vary with the sampled record. Before/after fingerprint was `7076255976c6a969c6bfbc93c7063309cf1b12415e388a70601cceb0ec63aa9f` over the smoke and 144 built inputs. No public snapshot pointer or Plan was modified. All evidence is LOCAL_ONLY.