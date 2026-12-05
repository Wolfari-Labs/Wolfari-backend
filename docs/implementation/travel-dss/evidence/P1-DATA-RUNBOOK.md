# Building the inactive P1 intake files

The intake reads one pinned Overture raw release, its legacy canonical mapping, the 34 source polygons used for that release, Golden records and overrides, and an offline Geofabrik Vietnam PBF. Run from the repository root under Node 24, after building @wolfari/dss-core and installing workspace dependencies. DuckDB needs its matching spatial extension (the observed local version is 1.5.6). The file stage writes outside Git. A PostgreSQL candidate takes its base ID from the integrator's target.

## Inputs for the 2026-12-05 run

```powershell
$dataDir = '.local/dss/artifacts/data'
python -B scripts/poi/dss-unpack.py .local/backups/worktree-cleanup-20261205 "$dataDir/inputs"
node scripts/poi/dss-intake.mjs --inputs "$dataDir/inputs" --raw .local/poi/overture/raw-vn-bbox-2026-10-21.0.parquet --pbf "$dataDir/inputs/vietnam-261121.osm.pbf" --pbf-revision 2026-11-21 --out "$dataDir/run-04"
```

The release manifest identifies its Overture S3 prefix and three bounding boxes. Boundary upstream is thanglequoc/vietnamese-provinces-database at 8b78ba5118715e1fa81769286724db79346abf52, with per-file digests in the archived build manifest. PBF upstream is the Geofabrik Vietnam extract dated 2026-11-21. Restore the exact archive membership into a fresh folder or verify an existing file before use. The Overture canonical build validates its raw checksum before reuse. A different release requires its own matching identity map. All evidence and restoration locations in this checkout are LOCAL_ONLY.

The intake records stage completions with the input fingerprint in a local DuckDB transaction. Use the same command and directory to resume. A new fingerprint requires a new output directory. A published manifest and successful reconciliation are required to consume outputs. Stop before activation if any artifact digest differs.

## Contents and interpretation

- `catalog.parquet` has one eligible canonical record per stable key inside scope. The source timestamp is nullable. Golden currently uses the attribution recorded by the Golden loader. New OSM records carry ODbL attribution and exact typed IDs. A way's representative surface point has provider quality. New OSM does not supply an Overture confidence score.
- `dispositions.parquet` maps each Overture raw ID, each OSM eligible object and every Golden row. An OSM object is eligible for this intake if it matches the open tag mapping in `dss-osm.sql` or a retained exact Golden ID. The PBF scan streams the entire extract. Roads and untagged way nodes serve geometry rather than becoming discovery POIs. Ambiguous relations without label geometry are quarantined with their typed IDs. Zero coordinates are never inserted.
- `field_evidence.parquet` preserves raw access/service/collection/last-admission fields. Normalized access hours require valid local intervals and a parseable grammar. A dated or public-holiday exception outside the implemented grammar retains raw evidence and a parse-failed status.
- `possible_duplicates.parquet` lists same-category, nearby, name-matched OSM/other records for later comparison. Those pairs remain independent source identities. Pre-existing release-matched Overture mappings keep established keys. Closures retain their rows and source status.
- `coverage.json` groups source dispositions by region and category, counts distinct catalog rows by region, and reports hours and duration statuses. `manifest.json` pins release hashes, artifact hashes and schema version.

## Official-source jobs

```powershell
node scripts/poi/dss-enrichment.mjs resume "$dataDir/official"
node scripts/poi/dss-enrichment.mjs inspect "$dataDir/official"
node scripts/poi/dss-enrichment.mjs retry "$dataDir/official"
node --test scripts/poi/dss-data.test.mjs
```

Each registry revision creates a finite set of work keyed by entity, field, source and revision. The SQLite write transaction owns the lease for one request. A crash releases the writer and rolls back incomplete work. Retries preserve attempts and earliest-next-attempt time. A new refresh cycle can supply a revision argument. The registry checks regional discovery portals separately from an exact operator page. A reachable portal contributes access evidence. Extracted operator hours require an exact entity name and structured data. Registry results have their own evidence report and source fetch time; a failed fetch writes only an attempt timestamp. A source with disallowed redirects, unsupported content, excess size or unresolved identity yields no promoted field.


## Apply a pinned official-source receipt to a new intake

Add all three optional arguments to the intake command for a new output directory: `--official-receipts <official-job-report.json> --official-sha256 <report-sha256> --as-of <UTC-instant>`. Obtain the digest with `Get-FileHash -Algorithm SHA256`. The receipt, source registry, adapter and as-of instant contribute to the new data revision. A completed older output can be inspected at its recorded revision. Supplying these options to an existing, differently pinned run is rejected.

The importer admits successful, exact-key/URL/province operator claims. It projects regular openings and bounded explicit civil-date exceptions, including closed dates, into planning facts. It retains conflicting values in the source ledger, with field status CONFLICT. Unrecognized holiday calendars or cross-midnight special opening specifications remain unresolved. Staleness uses the pinned as-of instant and the source's original fetch timestamp. The default new official job revision includes the parser version. To inspect an earlier collection, pass its recorded explicit revision to the inspect command.
