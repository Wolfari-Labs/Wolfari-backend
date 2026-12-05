import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { Region } from '@wolfari/dss-core';

// Source commit plus content pin. Files are sorted by ASCII basename then hashed
// as UTF-8 lines "basename:sha256(raw file bytes)\n".
export const DSS_BOUNDARY_V1 = Object.freeze({
  revision: '8b78ba5118715e1fa81769286724db79346abf52',
  manifestSha256: '4229a6dabbf9a2ca943cbff12f57dec9ad8d1882301d8af2c33845d8346757da',
});
type Point = [number, number];
type Box = [number, number, number, number];
type Polygon = { code: string; rings: Point[][]; box: Box };
const sha = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex');

function ring(raw: unknown): Point[] {
  if (!Array.isArray(raw) || raw.length < 4) throw Error('Invalid polygon ring length');
  const points = raw.map((p): Point => {
    if (
      !Array.isArray(p) ||
      p.length !== 2 ||
      !p.every(Number.isFinite) ||
      Math.abs(p[0]) > 180 ||
      Math.abs(p[1]) > 90
    )
      throw Error('Invalid polygon position');
    return [p[0], p[1]];
  });
  const first = points[0],
    last = points[points.length - 1];
  if (first[0] !== last[0] || first[1] !== last[1]) throw Error('Polygon ring is open');
  let twiceArea = 0;
  for (let i = 1; i < points.length; i++) {
    const [x, y] = points[i - 1],
      [xx, yy] = points[i];
    twiceArea += (x - first[0]) * (yy - first[1]) - (xx - first[0]) * (y - first[1]);
  }
  if (twiceArea === 0) throw Error('Degenerate polygon ring');
  return points;
}

function polygon(code: string, raw: unknown): Polygon {
  if (!Array.isArray(raw) || !raw.length) throw Error('Empty polygon');
  const rings = raw.map(ring);
  const box: Box = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [lon, lat] of rings[0]) {
    box[0] = Math.min(box[0], lon);
    box[1] = Math.min(box[1], lat);
    box[2] = Math.max(box[2], lon);
    box[3] = Math.max(box[3], lat);
  }
  return { code, rings, box };
}

function inRing(lon: number, lat: number, points: Point[]) {
  let inside = false;
  for (let i = 1; i < points.length; i++) {
    const [x, y] = points[i - 1],
      [xx, yy] = points[i];
    const dx = xx - x,
      dy = yy - y;
    if (
      (lon - x) * dy === (lat - y) * dx &&
      lon >= Math.min(x, xx) &&
      lon <= Math.max(x, xx) &&
      lat >= Math.min(y, yy) &&
      lat <= Math.max(y, yy)
    )
      return 'edge';
    if (y > lat !== yy > lat && lon < x + ((lat - y) * dx) / dy) inside = !inside;
  }
  return inside ? 'inside' : 'outside';
}

export class DssBoundaryIndex {
  private constructor(
    readonly revision: string,
    private readonly polygons: Polygon[],
    private readonly codes: Set<string>,
  ) {}
  has(code: string) {
    return this.codes.has(code);
  }

  static async load(
    directory: string,
    pin:
      | Readonly<typeof DSS_BOUNDARY_V1>
      | { revision: string; manifestSha256: string } = DSS_BOUNDARY_V1,
  ) {
    if (!/^[a-f0-9]{40}$/.test(pin.revision) || !/^[a-f0-9]{64}$/.test(pin.manifestSha256))
      throw Error('Invalid boundary pin');
    const commit = (await readFile(join(directory, 'COMMIT'), 'utf8')).trim();
    if (commit !== pin.revision) throw Error('Boundary revision mismatch');
    const names = (await readdir(directory)).filter((name) => name.endsWith('.geojson')).sort();
    if (names.length !== 34) throw Error('Expected all 34 province files');
    const codes = new Set<string>(),
      polygons: Polygon[] = [],
      checksums: string[] = [];
    for (const name of names) {
      const code = /^(\d{2})_[a-z0-9_]+\.geojson$/.exec(name)?.[1];
      if (!code || codes.has(code)) throw Error('Invalid or duplicate province filename');
      codes.add(code);
      const bytes = await readFile(join(directory, name));
      checksums.push(name + ':' + sha(bytes) + '\n');
      const doc = JSON.parse(bytes.toString('utf8'));
      if (doc.type !== 'FeatureCollection' || !Array.isArray(doc.features) || !doc.features.length)
        throw Error('Invalid province FeatureCollection');
      for (const f of doc.features) {
        if (f.type !== 'Feature' || f.properties?.code !== code)
          throw Error('Province code mismatch');
        const geometry = f.geometry;
        if (geometry?.type === 'Polygon') polygons.push(polygon(code, geometry.coordinates));
        else if (
          geometry?.type === 'MultiPolygon' &&
          Array.isArray(geometry.coordinates) &&
          geometry.coordinates.length
        ) {
          for (const item of geometry.coordinates) polygons.push(polygon(code, item));
        } else throw Error('Unsupported province geometry');
      }
    }
    if (sha(checksums.join('')) !== pin.manifestSha256) throw Error('Boundary content mismatch');
    return new DssBoundaryIndex(commit, polygons, codes);
  }

  byPoint(latitude: number, longitude: number): Region | null {
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
    let code: string | null = null;
    for (const p of this.polygons) {
      const [west, south, east, north] = p.box;
      if (longitude < west || longitude > east || latitude < south || latitude > north) continue;
      const exterior = inRing(longitude, latitude, p.rings[0]);
      if (exterior === 'edge') return null;
      if (exterior === 'outside') continue;
      let inHole = false;
      for (const hole of p.rings.slice(1)) {
        const position = inRing(longitude, latitude, hole);
        if (position === 'edge') return null;
        if (position === 'inside') {
          inHole = true;
          break;
        }
      }
      if (inHole) continue;
      if (code && code !== p.code) return null;
      code = p.code;
    }
    return code ? { code, boundary_revision: this.revision } : null;
  }
}

// Concurrent requests share one verified load per configured deployment directory.
const configured = new Map<string, Promise<DssBoundaryIndex>>();
export async function loadConfiguredDssBoundary(directory: string | undefined) {
  if (!directory?.trim()) return null;
  const path = resolve(directory);
  let pending = configured.get(path);
  if (!pending) {
    pending = DssBoundaryIndex.load(path).catch((error) => {
      configured.delete(path);
      throw error;
    });
    configured.set(path, pending);
  }
  return pending;
}
