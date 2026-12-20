# Local place data and routing

[Back to the README](../../README.md#quick-start) · [Development environment](../architecture/development-environment.md)

Use this guide if you need place data or directions after starting the Backend. Before loading anything, check the development configuration and confirm which database it targets. These commands document the setup procedure. They have not been run as part of this documentation update.

## Đà Nẵng places

Start with the [base list](../../data/poi/danang_golden.csv) and [reviewed overrides](../../data/poi/danang_golden.overrides.csv). The [loader](../../scripts/poi/load-golden.mjs) gives approved overrides precedence. Preview the changes first.

```sh
corepack pnpm poi:load --dry-run
```

To update coordinates, set `NOMINATIM_EMAIL` in your local environment before running `corepack pnpm poi:fetch` and `corepack pnpm poi:candidates`. Both commands call external services. Follow each provider’s usage policy, inspect the [review list](../../data/poi/danang_golden.review.md) and set `coord_verified=true` only after checking the coordinates.

Once the local database has all migrations applied, run `corepack pnpm poi:load` to activate the new snapshot. Read the [place search contract](../api/places.openapi.json), [Overture workflow](../architecture/poi-overture.md) and [POI image guide](../architecture/poi-images.md) before expanding coverage. Each image in MinIO has its own source and terms of use.

## Road routing with OSRM

The [routing API](../api/travel-route.openapi.json) takes an ordered list of points. The [route service](../../apps/travel-intelligence-service/src/route.service.ts) reads `OSRM_URL` for driving, `OSRM_WALKING_URL` for walking and `OSRM_CYCLING_URL` for cycling. Each mode needs its matching routing profile.

This example uses Bash, Docker, curl and the Vietnam extract from [Geofabrik](https://download.geofabrik.de/asia/vietnam.html). Start at the repository root and use a fresh data directory. Allow enough memory and disk space to process the map. If a routing graph or a container with the same name already exists, inspect the current setup before rebuilding it.

```bash
mkdir -p .local/osrm
cd .local/osrm
curl -fLO https://download.geofabrik.de/asia/vietnam-latest.osm.pbf
image=ghcr.io/project-osrm/osrm-backend:v5.27.1
docker run --rm -t -v "$PWD:/data" "$image" osrm-extract -p /opt/car.lua /data/vietnam-latest.osm.pbf
docker run --rm -t -v "$PWD:/data" "$image" osrm-partition /data/vietnam-latest.osrm
docker run --rm -t -v "$PWD:/data" "$image" osrm-customize /data/vietnam-latest.osrm
docker run -d --name wolfari-osrm -p 127.0.0.1:5001:5000 -v "$PWD:/data" "$image" osrm-routed --algorithm mld /data/vietnam-latest.osrm
curl "http://127.0.0.1:5001/route/v1/driving/108.22,16.06;108.24,16.05?overview=false"
```

On Windows, check that Docker resolves the volume’s absolute path correctly. For this example, set `OSRM_URL=http://127.0.0.1:5001` in the Travel service configuration. If the service returns `503`, clients should clearly distinguish a straight-line fallback from a calculated route. The [demo provider configuration](../architecture/demo-live-providers.md) is for test environments only.

## Optional fare tracking

On a new machine, set `SEARCHAPI_API_KEY` in a private environment before running `corepack pnpm env:init` to configure Google Flights through SearchApi. To switch providers or re-enable the worker, see [Price Watch](../architecture/price-watch-core.md) and `corepack pnpm price-watch:setup`. Keep keys and sensitive results out of Git. Check quotas and costs before using a live provider.
