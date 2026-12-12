import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, rmdir, writeFile, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { renderPlanPdf } from './plan-pdf.service';
import { readPlanLists, type ActivityRow, type DressCodeRow } from './planning/plan.projection';
import { readEffectiveDresscode, type TypedDecision } from './dresscode/v11-read-model';
import type { ConfirmedScope } from './dresscode/effective-dresscode';
import type { ScopeSelection } from './dresscode/v11-domain';
import type { QueryClient } from './trip-common';

const tripId = '00000000-0000-4000-8000-000000000001';
const ownerId = '00000000-0000-4000-8000-000000000002';
const id = (number: number) => `00000000-0000-4000-8000-${String(number).padStart(12, '0')}`;
const trip = {
  name: 'Huế - Hội An: quy ước trang phục',
  description: 'Kế hoạch thử nghiệm xuất PDF có dấu tiếng Việt.',
  start_at: new Date('2026-12-09T00:00:00+07:00'),
  end_at: new Date('2026-12-12T00:00:00+07:00'),
  timezone: 'Asia/Ho_Chi_Minh',
  plan_version: 11,
};

function activity(number: number, title: string, startsAt: string): ActivityRow {
  return {
    id: id(number),
    trip_id: tripId,
    title,
    description: null,
    public_description: null,
    activity_type: 'VISIT',
    selected_location_id: null,
    starts_at: startsAt,
    ends_at: null,
    scheduled_date: null,
    position: number - 10,
    status: 'TODO',
    source: 'MANUAL',
    completed_by_user_id: null,
    completed_at: null,
    created_by_user_id: ownerId,
  };
}

const activities = [
  activity(10, 'Đại Nội: áo dài và tự do màu', '2026-12-09T08:00:00+07:00'),
  activity(11, 'Chợ Đông Ba: kế thừa buổi sáng', '2026-12-09T10:00:00+07:00'),
  activity(12, 'Dạo phố chiều: kế thừa ngày', '2026-12-09T15:00:00+07:00'),
  activity(13, 'Hội An: kế thừa cả chuyến', '2026-12-10T18:00:00+07:00'),
];
const baseScope: ScopeSelection = {
  scope_type: 'TRIP',
  scope_key: 'TRIP',
  target_id: null,
  plan_date: null,
  session: null,
  selection_mode: 'ALL',
  activity_ids: [],
};

function decision(
  number: number,
  selected: Partial<ScopeSelection>,
  rules: ConfirmedScope['attributes'],
  active = true,
): TypedDecision {
  return {
    id: id(number),
    trip_id: tripId,
    proposal_id: id(number + 100),
    scope_key: selected.scope_key ?? 'TRIP',
    scope_version: 1,
    active,
    attributes: rules,
    snapshot: { ...baseScope, ...selected, title: `Quy ước ${number}` },
    coverage: [],
    effective_at: '2026-12-08T08:00:00.000Z',
    ended_at: active ? null : '2026-12-08T09:00:00.000Z',
    decided_by: ownerId,
  };
}

const decisions: TypedDecision[] = [
  decision(
    20,
    {},
    {
      COLOR: {
        rule: { mode: 'FIXED', primary_color: { name_vi: 'Tím Huế', hex: '#800080' } },
        provenance: { origin: 'POLL', poll_id: id(200), option_id: id(201) },
      },
    },
  ),
  decision(
    21,
    {
      scope_type: 'DAY',
      scope_key: 'DAY:2026-12-09',
      target_id: '2026-12-09',
      plan_date: '2026-12-09',
    },
    {
      GARMENT: {
        rule: {
          mode: 'REQUIRED',
          name: 'Áo thun nhóm',
          accepted_variants: ['Áo thun cổ tròn', 'Áo polo'],
        },
        provenance: { origin: 'DIRECT' },
      },
    },
  ),
  decision(
    22,
    {
      scope_type: 'SESSION',
      scope_key: 'SESSION:2026-12-09:MORNING',
      plan_date: '2026-12-09',
      session: 'MORNING',
    },
    {
      COLOR: {
        rule: { mode: 'FREE' },
        provenance: { origin: 'POLL', poll_id: id(202), option_id: id(203) },
      },
    },
  ),
  decision(
    23,
    { scope_type: 'ACTIVITY', scope_key: `ACTIVITY:${id(10)}`, target_id: id(10) },
    {
      COLOR: { rule: { mode: 'INHERIT' }, provenance: { origin: 'DIRECT' } },
      GARMENT: {
        rule: {
          mode: 'RECOMMENDED',
          name: 'Áo dài',
          accepted_variants: ['Áo dài nam', 'Áo dài nữ', 'Áo dài trung tính'],
        },
        provenance: { origin: 'POLL', poll_id: id(204), option_id: id(205) },
      },
    },
  ),
  decision(
    24,
    { scope_type: 'ACTIVITY', scope_key: `ACTIVITY:${id(13)}`, target_id: id(13) },
    {
      GARMENT: { rule: { mode: 'FREE' }, provenance: { origin: 'DIRECT' } },
    },
    false,
  ),
];

const legacy: DressCodeRow = {
  id: id(30),
  trip_id: tripId,
  scope_type: 'TRIP',
  plan_date: null,
  activity_id: null,
  label: 'Màu đỏ cũ',
  description: 'Nội dung cũ chưa được diễn giải thành quy ước có kiểu.',
  public_description: null,
  source: 'MANUAL',
};

/** Query fake preserves the real read-model boundary; accessing polls or pending proposals fails. */
function reader(storedDecisions = decisions) {
  const query = vi.fn(async (sql: string, values: unknown[]) => {
    expect(values[0]).toBe(tripId);
    expect(sql).toMatch(/^\s*SELECT\b/);
    expect(sql).not.toMatch(/FOR UPDATE|dresscode_v11_(?:proposals|rounds|votes)/i);
    if (sql.includes('FROM dresscode_v11_decisions')) {
      expect(sql).toMatch(/\bAND active\b/);
      return { rows: storedDecisions.filter((item) => item.active) };
    }
    if (sql.includes('FROM activities a JOIN trips')) {
      return {
        rows: activities.map((item) => ({
          id: item.id,
          title: item.title,
          activity_type: item.activity_type,
          plan_date: item.id === id(13) ? '2026-12-10' : '2026-12-09',
          local_hour:
            item.id === id(10) ? 8 : item.id === id(11) ? 10 : item.id === id(12) ? 15 : 18,
          session: null,
        })),
      };
    }
    if (sql.includes('FROM activities WHERE')) return { rows: activities };
    if (sql.includes('FROM selected_locations')) return { rows: [] };
    if (sql.includes('FROM dress_codes')) return { rows: [legacy] };
    if (sql.includes('FROM packing_items')) return { rows: [] };
    throw Error(`Unexpected query in read-only Plan snapshot: ${sql}`);
  });
  return { client: { query } as unknown as QueryClient, query };
}

const popplerAvailable = spawnSync('pdftotext', ['-v'], { windowsHide: true }).status === 0;
let directory: string;
let pdf: Buffer;
let plan: Awaited<ReturnType<typeof readPlanLists>>;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'wolfari-dresscode-pdf-'));
  plan = await readPlanLists(reader().client, tripId, trip.plan_version);
  pdf = await renderPlanPdf({ trip, plan });
  await writeFile(join(directory, 'dresscode.pdf'), pdf);
  if (process.env.WOLFARI_PDF_TEST_OUTPUT) {
    const output = resolve(process.env.WOLFARI_PDF_TEST_OUTPUT);
    await mkdir(output, { recursive: true });
    await writeFile(join(output, 'dresscode-regression.pdf'), pdf);
  }
});

afterAll(async () => {
  if (directory) {
    await unlink(join(directory, 'dresscode.pdf')).catch(() => undefined);
    await rmdir(directory);
  }
});

describe('typed Dresscode in Plan and PDF', () => {
  it('shares the read-only effective projection across all four scopes and preserves provenance', async () => {
    const shared = await readEffectiveDresscode(reader().client, tripId);
    expect(plan.effective_dresscode).toEqual(shared);
    expect(shared[id(10)]).toMatchObject({
      color: {
        mode: 'FREE',
        source: { scope_key: 'SESSION:2026-12-09:MORNING' },
        inheritance_path: [{ scope_key: `ACTIVITY:${id(10)}` }],
      },
      garment: {
        mode: 'RECOMMENDED',
        rule: { name: 'Áo dài' },
        source: { scope_key: `ACTIVITY:${id(10)}`, provenance: { origin: 'POLL' } },
      },
    });
    expect(shared[id(11)]).toMatchObject({
      color: { mode: 'FREE', source: { scope_type: 'SESSION' } },
      garment: { mode: 'REQUIRED', source: { scope_type: 'DAY' } },
    });
    expect(shared[id(12)]).toMatchObject({
      color: { mode: 'FIXED', source: { scope_type: 'TRIP' } },
      garment: { mode: 'REQUIRED', rule: { accepted_variants: ['Áo thun cổ tròn', 'Áo polo'] } },
    });
    expect(shared[id(13)]).toMatchObject({
      color: { mode: 'FIXED', source: { scope_type: 'TRIP' } },
      garment: { mode: 'UNSET', rule: null, source: null },
    });
  });

  it('does not read drafts, ready results, votes, or inactive decisions into the Plan snapshot', async () => {
    const fixture = reader();
    const snapshot = await readPlanLists(fixture.client, tripId, trip.plan_version);
    expect(fixture.query.mock.calls.map(([sql]) => sql).join('\n')).not.toMatch(
      /dresscode_v11_(?:proposals|rounds|votes)/,
    );
    expect(snapshot.effective_dresscode?.[id(13)]?.garment.mode).toBe('UNSET');
    expect(snapshot.dress_codes).toEqual([{ ...legacy, plan_version: trip.plan_version }]);
    const empty = await readPlanLists(reader([]).client, tripId, trip.plan_version);
    expect(empty).not.toHaveProperty('effective_dresscode');
  });

  it('renders an actual PDF with the embedded Vietnamese font', () => {
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
    expect(pdf.length).toBeGreaterThan(10_000);
    expect(pdf.toString('latin1')).toMatch(/\/FontFile2\b/);
  });

  it.skipIf(!popplerAvailable)(
    'extracts Vietnamese effective rules and clearly labels historical data',
    () => {
      const extraction = spawnSync(
        'pdftotext',
        ['-enc', 'UTF-8', '-layout', join(directory, 'dresscode.pdf'), '-'],
        {
          encoding: 'utf8',
          windowsHide: true,
        },
      );
      expect(extraction.status, extraction.stderr).toBe(0);
      const text = extraction.stdout.normalize('NFC').replace(/\s+/g, ' ');
      expect(text).toContain('Huế - Hội An: quy ước trang phục');
      expect(text).toContain('Màu · Tự do');
      expect(text).toContain('Màu chính · Tím Huế #800080');
      expect(text).toContain('Khuyến khích · Áo dài');
      expect(text).toContain('Bắt buộc · Áo thun nhóm');
      expect(text).toContain('Chấp nhận · Áo dài nam, Áo dài nữ, Áo dài trung tính');
      expect(text).toContain('Trang phục · Chưa có quy ước');
      expect(text).not.toContain('Trang phục · Tự do');
      expect(text).toContain('Dresscode cũ - Cần rà soát');
      expect(text).toContain('Chỉ đọc - Cần rà soát · Cả chuyến đi');
      expect(text).toContain('Màu đỏ cũ');
    },
  );

  it.skipIf(!popplerAvailable)(
    'keeps unset color distinct from explicitly free garments in the PDF',
    async () => {
      const garmentOnly = await readPlanLists(
        reader([
          decision(
            40,
            {},
            {
              GARMENT: { rule: { mode: 'FREE' }, provenance: { origin: 'DIRECT' } },
            },
          ),
        ]).client,
        tripId,
        trip.plan_version,
      );
      const content = await renderPlanPdf({ trip, plan: garmentOnly });
      if (process.env.WOLFARI_PDF_TEST_OUTPUT) {
        await writeFile(
          join(resolve(process.env.WOLFARI_PDF_TEST_OUTPUT), 'dresscode-free-unset.pdf'),
          content,
        );
      }
      const extraction = spawnSync('pdftotext', ['-enc', 'UTF-8', '-layout', '-', '-'], {
        input: content,
        encoding: 'utf8',
        windowsHide: true,
      });
      expect(extraction.status, extraction.stderr).toBe(0);
      const text = extraction.stdout.normalize('NFC').replace(/\s+/g, ' ');
      expect(text).toContain('Màu · Chưa có quy ước');
      expect(text).toContain('Trang phục · Tự do');
      expect(text).not.toContain('Màu · Tự do');
      expect(text).not.toContain('Màu chính ·');
      expect(text).not.toContain('Bắt buộc ·');
    },
  );
});
