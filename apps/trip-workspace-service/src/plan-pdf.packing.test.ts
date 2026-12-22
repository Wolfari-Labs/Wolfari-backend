import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { carrierLine, renderPlanPdf, type PackingCarrier } from './plan-pdf.service';
import { projectPackingItem, type PackingRow } from './planning/plan.projection';

const id = (number: number) => `00000000-0000-4000-8000-${String(number).padStart(12, '0')}`;
const packing = (number: number, name: string, assigned_member_id: string | null) =>
  projectPackingItem(
    {
      id: id(number),
      trip_id: id(1),
      name,
      quantity: '1.00',
      unit: 'cái',
      note: null,
      category: null,
      assigned_member_id,
      due_at: null,
      status: 'TODO',
      source: 'MANUAL',
      completed_by_user_id: null,
      completed_at: null,
    } satisfies PackingRow,
    3,
  );
const longName = 'Nguyễn Hoàng Phương Quỳnh Thảo Vy Đặng Trần Thị Diễm Hương Giang Ngọc Ánh Tuyết';
const carriers = new Map<string, PackingCarrier>([
  [id(101), { name: 'Nguyễn Thị Ánh Tuyết', left: false }],
  [id(102), { name: 'Đỗ Hữu Phước', left: false }],
  [id(103), { name: 'Lưu Quỳnh Như', left: true }],
  [id(104), { name: null, left: false }],
  [id(105), { name: longName, left: false }],
]);

describe('C2: who carries each packing item in the PDF', () => {
  it('separates nobody, a departed member and a name that could not be loaded', () => {
    expect(carrierLine(null, carriers)).toBe('Người mang · Chưa phân công');
    expect(carrierLine(id(101), carriers)).toBe('Người mang · Nguyễn Thị Ánh Tuyết');
    expect(carrierLine(id(103), carriers)).toBe('Người mang · Lưu Quỳnh Như (đã rời nhóm)');
    for (const map of [carriers, undefined])
      expect(carrierLine(id(104), map)).toBe('Người mang · Đã phân công (chưa tải được tên)');
  });

  // Xpdf's build exits 99 for -v, so only a missing program counts as unavailable.
  const extractor = spawnSync('pdftotext', ['-v'], { windowsHide: true }).error === undefined;
  it.skipIf(!extractor)('prints Vietnamese names next to the right item', async () => {
    const content = await renderPlanPdf({
      trip: {
        name: 'Đà Lạt cuối năm',
        description: null,
        start_at: new Date('2026-12-28T00:00:00+07:00'),
        end_at: new Date('2026-12-31T00:00:00+07:00'),
        timezone: 'Asia/Ho_Chi_Minh',
        plan_version: 3,
      },
      plan: {
        activities: [],
        selected_locations: [],
        dress_codes: [],
        packing_items: [
          packing(11, 'Sạc dự phòng', id(101)),
          packing(12, 'Sạc dự phòng', id(102)),
          packing(13, 'Lều', id(103)),
          packing(14, 'Bếp ga', id(104)),
          packing(15, 'Đèn pin', null),
          packing(16, 'Túi y tế', id(105)),
        ],
      },
      carriers,
    });
    if (process.env.WOLFARI_PDF_TEST_OUTPUT) {
      const output = resolve(process.env.WOLFARI_PDF_TEST_OUTPUT);
      await mkdir(output, { recursive: true });
      await writeFile(join(output, 'packing-carriers.pdf'), content);
    }
    const directory = await mkdtemp(join(tmpdir(), 'wolfari-packing-pdf-'));
    const file = join(directory, 'plan.pdf');
    await writeFile(file, content);
    const extraction = spawnSync('pdftotext', ['-enc', 'UTF-8', '-layout', file, '-'], {
      encoding: 'utf8',
      windowsHide: true,
    });
    await rm(directory, { recursive: true });
    expect(extraction.status, extraction.stderr).toBe(0);
    const text = extraction.stdout.normalize('NFC').replace(/\s+/g, ' ');
    const item = (name: string, carrier: string) =>
      new RegExp(`${name} (?:Chưa chuẩn bị )?Số lượng 1.00 cái Người mang · ${carrier}`);
    expect(text).toMatch(item('Sạc dự phòng', 'Nguyễn Thị Ánh Tuyết'));
    expect(text).toMatch(item('Sạc dự phòng', 'Đỗ Hữu Phước'));
    expect(text).toMatch(item('Lều', 'Lưu Quỳnh Như \\(đã rời nhóm\\)'));
    expect(text).toMatch(item('Bếp ga', 'Đã phân công \\(chưa tải được tên\\)'));
    expect(text).toMatch(item('Đèn pin', 'Chưa phân công'));
    expect(text).toMatch(item('Túi y tế', longName));
  });
});
