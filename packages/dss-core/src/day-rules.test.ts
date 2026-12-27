import { describe, expect, it } from 'vitest';
import { solveRouteDay } from './index';
import type { EngineDay, EngineVisit, Field, Hours, PlanningProfile } from './index';

const DATE = '2027-01-09'; // Saturday
const at = (clock: string) => Date.parse(`${DATE}T${clock}:00+07:00`);
const clockOf = (iso?: string) =>
  iso && new Date(Date.parse(iso) + 7 * 3600000).toISOString().slice(11, 16);
const minutes = (clock: string) => Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3));

const open = (from: string, to: string): Field<Hours> => ({
  value: {
    raw: `${from}-${to}`,
    kind: 'ACCESS',
    timezone: 'Asia/Ho_Chi_Minh',
    parser_version: 'fixture',
    windows: [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({
      weekday,
      start_minute: minutes(from),
      end_minute: to === '24:00' ? 1440 : minutes(to),
    })),
    exceptions: [],
  },
  origin: 'PROVIDER',
  status: 'SOURCE_SUPPORTED',
  stale: null,
  evidence: null,
});
const profile = (over: Partial<PlanningProfile> = {}): PlanningProfile => ({
  priority: 3,
  area: null,
  preferred: [],
  season: null,
  meals: [],
  indoor: null,
  ticket_vnd: null,
  tip: null,
  ...over,
});
const stop = (id: string, node: number | null, over: Partial<EngineVisit> = {}): EngineVisit => ({
  identity: { activity_id: id },
  requested: true,
  movable: false,
  node,
  taxonomy: 'museum',
  savedMinutes: 60,
  hours: open('07:00', '22:00'),
  approved: true,
  ...over,
});
const saved = (id: string, node: number | null, from: string, to: string, movable = false) =>
  stop(id, node, { interval: { startMs: at(from), endMs: at(to) }, movable, savedMinutes: null });

/** Places on a line, `drive` minutes apart; listed nodes have no road to the others. */
function day(visits: EngineVisit[], over: Partial<EngineDay> = {}, drive = 10, cut: number[] = []) {
  const nodes = [...Array(1 + Math.max(0, ...visits.map((v) => v.node ?? 0))).keys()];
  return {
    date: DATE,
    windows: [{ startMs: at('08:00'), endMs: at('21:00') }],
    visits,
    matrix: nodes.map((a) =>
      nodes.map((b) =>
        a !== b && (cut.includes(a) || cut.includes(b))
          ? { durationMs: null, reason: 'SNAP_TOO_FAR' }
          : { durationMs: Math.abs(a - b) * drive * 60000, distanceM: Math.abs(a - b) * 5000 },
      ),
    ),
    applyMode: 'ORDER_AND_TIME' as const,
    ...over,
  };
}
function plan(input: EngineDay) {
  const { result, newConflict } = solveRouteDay(input);
  const rows = new Map(
    result.outcomes.map((o) => [
      o.activity_id!,
      o.status === 'UNPLACED'
        ? { status: o.status, reason: o.reason }
        : {
            status: o.status,
            from: clockOf(o.timing.starts_at)!,
            to: clockOf(o.timing.ends_at)!,
            why: o.explanation!.reasons,
            travel: o.explanation!.travel_from_previous,
            open: o.explanation!.open,
          },
    ]),
  );
  const breaks = result.breaks!.map(
    (b) => `${b.kind} ${clockOf(b.starts_at)}-${clockOf(b.ends_at)}`,
  );
  return { result, newConflict, rows, breaks, of: (id: string) => rows.get(id)! };
}

describe('one bad stop never costs the rest of the day', () => {
  it('leaves out only the place without a road, with its own reason', () => {
    const { of } = plan(
      day([stop('a', 0), stop('b', 1), stop('cable', 2, { savedMinutes: 360 })], {}, 10, [2]),
    );
    expect([of('a').status, of('b').status]).toEqual(['SCHEDULED_CHECKED', 'SCHEDULED_CHECKED']);
    expect(of('cable')).toEqual({ status: 'UNPLACED', reason: 'SNAP_TOO_FAR' });
  });
  it.each([
    ['lunch', '12:00', '13:00'],
    ['breakfast before the day', '06:00', '07:00'],
    ['dinner after the day', '21:30', '22:30'],
  ])('works around a saved %s that has no location', (_, from, to) => {
    const { of, result } = plan(
      day([stop('a', 0), saved('meal', null, from, to), stop('b', 1), stop('c', 2)]),
    );
    expect(result.counts).toMatchObject({ unplaced: 0, retained_fixed: 1 });
    expect(of('meal')).toMatchObject({ status: 'RETAINED_FIXED', from, to, why: ['FIXED'] });
    if (from === '12:00')
      for (const id of ['a', 'b', 'c'])
        expect(of(id).to! <= '12:00' || of(id).from! >= '13:00').toBe(true);
  });
  it('repairs a saved day with several faults at once', () => {
    const faulty = [
      saved('a', 0, '08:00', '10:00', true),
      saved('b', 1, '10:02', '13:00', true),
      saved('c', 2, '13:01', '16:00', true),
      { ...saved('museum', 3, '16:01', '17:31', true), hours: open('08:00', '17:00') },
    ];
    const { result, of, newConflict } = plan(day(faulty));
    expect(result.counts.unplaced).toBe(0);
    expect(of('museum').to! <= '17:00').toBe(true);
    expect(newConflict).toBe(false);
  });
  it('keeps the old time of an activity free while it finds no better one', () => {
    const { of } = plan(
      day([
        { ...saved('closed', 0, '09:00', '11:00', true), hours: open('05:00', '06:00') },
        stop('free', 1),
      ]),
    );
    expect(of('closed').status).toBe('UNPLACED');
    expect(of('free').to! <= '09:00' || of('free').from! >= '11:00').toBe(true);
  });
  it('reports a clash between saved activities and still schedules the others', () => {
    const { result, of } = plan(
      day([saved('x', 0, '10:00', '12:00'), saved('y', 1, '11:00', '13:00'), stop('new', 2)]),
    );
    expect(result.warnings.map((w) => w.reason)).toContain('FIXED_INTERVAL_CONFLICT');
    expect(of('new').status).toMatch(/^SCHEDULED/);
    expect(result.proposal_assessment.feasibility).toBe('INDETERMINATE');
    expect(result.resulting_plan_assessment.feasibility).toBe('INFEASIBLE');
  });
});

describe('a day people can follow', () => {
  it('keeps at least ten minutes between places and starts on round minutes', () => {
    const { of } = plan(day([stop('a', 0), stop('b', 1), stop('same', 1)], {}, 7));
    const order = ['a', 'b', 'same'].map(of).sort((p, q) => (p.from! < q.from! ? -1 : 1));
    for (const row of order) expect(minutes(row.from!) % 5).toBe(0);
    const [ab, bSame] = [of('b'), of('same')];
    expect(minutes(order[2].from!) - minutes(order[0].to!)).toBeGreaterThanOrEqual(77);
    // Two visits behind the same gate need no transfer.
    expect(Math.min(...[ab.to!, bSame.to!].map(minutes))).toBe(
      Math.max(...[ab.from!, bSame.from!].map(minutes)),
    );
  });
  it('does not leave a long hole to save a few minutes of driving', () => {
    const market = stop('market', 1, { hours: open('18:00', '23:00') });
    const { of } = plan(
      day(
        [stop('a', 0), market, stop('hill', 2)],
        { windows: [{ startMs: at('15:00'), endMs: at('22:00') }] },
        3,
      ),
    );
    expect(of('hill').from! < of('market').from!).toBe(true);
  });
  it('visits places at their good time of day, reviewed or usual', () => {
    const evening = profile({ preferred: [{ start_minute: 1080, end_minute: 1320 }] });
    const { of } = plan(
      day(
        [
          stop('lanterns', 0, { profile: evening }),
          stop('beach', 1, { taxonomy: 'beach' }),
          stop('bar', 2, { taxonomy: 'bar_nightlife', hours: open('16:00', '23:00') }),
          stop('museum', 3),
        ],
        { windows: [{ startMs: at('08:00'), endMs: at('23:00') }] },
      ),
    );
    expect(of('lanterns').from! >= '17:30').toBe(true);
    expect(of('beach').to! <= '10:00' || of('beach').from! >= '15:00').toBe(true);
    expect(of('bar').from! >= '18:30').toBe(true);
    expect(of('lanterns').why).toContain('BEST_TIME');
  });
  it('is on time for a show that only runs on some days', () => {
    const show = profile({
      priority: 5,
      preferred: [
        { start_minute: 1245, end_minute: 1290, weekdays: [6, 7] },
        { start_minute: 1110, end_minute: 1320, weekdays: [1, 2, 3, 4, 5] },
      ],
    });
    const visits = [stop('bridge', 0, { profile: show, savedMinutes: 30 }), stop('walk', 1)];
    const windows = [{ startMs: at('15:00'), endMs: at('22:00') }];
    expect(plan(day(visits, { windows })).of('bridge').from).toBe('20:45');
  });
  it('places a visit that runs past midnight in hours that do', () => {
    const hours = open('18:00', '24:00');
    hours.value!.windows = hours.value!.windows.flatMap((w) => [
      w,
      { ...w, start_minute: 0, end_minute: 120 },
    ]);
    const windows = [{ startMs: at('23:00'), endMs: at('23:00') + 3 * 3600000 }];
    const { of } = plan(day([stop('bar', 0, { hours, savedMinutes: 90 })], { windows }));
    expect(of('bar')).toMatchObject({ from: '23:00', to: '00:30' });
  });
});

describe('meals', () => {
  const restaurant = (id: string, node: number) => stop(id, node, { taxonomy: 'restaurant' });
  it('puts restaurants at meal times and never two in a row', () => {
    const { of } = plan(
      day([restaurant('one', 0), restaurant('two', 1), stop('a', 2), stop('b', 3)]),
    );
    const [lunch, dinner] = [of('one').from!, of('two').from!].sort();
    expect(lunch >= '11:00' && lunch <= '13:00').toBe(true);
    expect(dinner >= '17:30' && dinner <= '20:00').toBe(true);
    expect(of('one').why).toContain('MEAL_TIME');
  });
  it('says so when no meal time is left', () => {
    const windows = [{ startMs: at('14:00'), endMs: at('17:00') }];
    expect(plan(day([restaurant('late', 0)], { windows })).of('late')).toEqual({
      status: 'UNPLACED',
      reason: 'OUTSIDE_MEAL_TIME',
    });
  });
  it('treats a bar on the restaurant list as a bar', () => {
    const bar = { ...restaurant('sky', 0), profile: profile() };
    const windows = [{ startMs: at('14:00'), endMs: at('17:00') }];
    expect(plan(day([bar], { windows })).of('sky').status).toBe('SCHEDULED_CHECKED');
  });
  const long = [0, 1, 2, 3].map((i) => stop(`v${i}`, i, { savedMinutes: 90 }));
  it('uses the morning before a lunch that cannot move', () => {
    const hill = {
      preferred: [
        { start_minute: 420, end_minute: 630 },
        { start_minute: 870, end_minute: 1050 },
      ],
    };
    const { result } = solveRouteDay(
      day([
        saved('old-town', 3, '09:00', '11:00', true),
        { ...saved('hill', 2, '10:30', '12:00', true), profile: profile({ priority: 5, ...hill }) },
        { ...saved('lunch', 1, '12:00', '13:00'), isMeal: true },
        saved('bridge', 0, '13:05', '13:35', true),
      ]),
    );
    const first = result.outcomes
      .flatMap((o) => (o.timing ? [clockOf(o.timing.starts_at)!] : []))
      .sort()[0];
    expect(result.counts.unplaced).toBe(0);
    expect(first! < '09:30').toBe(true);
  });

  it('keeps a saved lunch at lunchtime wherever it takes place', () => {
    const beach = {
      taxonomy: 'beach',
      profile: profile({ preferred: [{ start_minute: 930, end_minute: 1080 }] }),
    };
    const { result } = solveRouteDay(
      day([
        { ...saved('lunch', 1, '12:00', '13:00', true), ...beach, isMeal: true },
        saved('museum', 2, '12:30', '14:00', true),
        saved('market', 3, '09:00', '10:00', true),
      ]),
    );
    const lunch = result.outcomes.find((o) => o.activity_id === 'lunch')!;
    const start = clockOf(lunch.timing?.starts_at)!;
    expect(start >= '11:00' && start <= '13:00').toBe(true);
    expect(result.breaks?.some((b) => b.kind === 'LUNCH') ?? false).toBe(false);
  });

  it('keeps lunch free only when nothing covers it', () => {
    expect(plan(day(long)).breaks).toEqual([expect.stringMatching(/^LUNCH 1[12]:/)]);
    expect(plan(day(long, { mealBreaks: false })).breaks).toEqual([]);
    expect(plan(day(long, { applyMode: 'ORDER_ONLY' })).breaks).toEqual([]);
    expect(plan(day([...long, restaurant('lunch', 1)])).breaks).toEqual([]);
    expect(plan(day([...long, saved('own lunch', null, '12:00', '13:00')])).breaks).toEqual([]);
    // Six hours on a mountain include lunch.
    expect(plan(day([stop('mountain', 0, { savedMinutes: 360 })])).breaks).toEqual([]);
  });
  it('does not wait for lunch when an open place fits before it', () => {
    const { of } = plan(day([stop('a', 0, { savedMinutes: 120 }), stop('b', 1), stop('c', 2)]));
    const second = ['a', 'b', 'c'].map((id) => of(id).from!).sort()[1];
    expect(second <= '10:30').toBe(true);
  });
});

describe('what gives way on a full day', () => {
  const windows = [{ startMs: at('08:00'), endMs: at('13:00') }];
  it('leaves out minor places before a famous one that takes longer', () => {
    const famous = stop('famous', 0, { savedMinutes: 240, profile: profile({ priority: 5 }) });
    const minor = [1, 2, 3, 4].map((i) =>
      stop(`minor${i}`, i, { profile: profile({ priority: 2 }) }),
    );
    const { of } = plan(day([...minor, famous], { windows }));
    expect(of('famous').status).toBe('SCHEDULED_CHECKED');
    expect(of('minor4')).toEqual({ status: 'UNPLACED', reason: 'NO_FEASIBLE_INSERTION_FOUND' });
  });
  it('lets a place out of season go first', () => {
    const island = profile({ priority: 5, season: [4, 5, 6] });
    const visits = [
      stop('island', 0, { savedMinutes: 240, profile: island }),
      stop('town', 1, { savedMinutes: 180 }),
    ];
    const { of } = plan(day(visits, { windows }));
    expect([of('island').status, of('town').status]).toEqual(['UNPLACED', 'SCHEDULED_CHECKED']);
  });
  it('names closing as the reason only for the place that is closed', () => {
    const { of } = plan(day([stop('a', 0), stop('shut', 1, { hours: open('08:00', '08:30') })]));
    expect(of('shut')).toEqual({ status: 'UNPLACED', reason: 'NO_OPEN_INTERVAL_LONG_ENOUGH' });
  });
});

describe('explanations and notes', () => {
  it('states travel, opening hours and closeness as facts of the plan', () => {
    const area = profile({ area: 'Old town' });
    const visits = [
      stop('first', 0, { profile: area }),
      stop('second', 1, { profile: area, hours: open('07:00', '11:00') }),
    ];
    const { of, result } = plan(day(visits, { startAnchor: 0, endAnchor: 0 }));
    const later = [of('first'), of('second')].sort((p, q) => (p.from! < q.from! ? -1 : 1))[1];
    expect(later.why).toEqual(expect.arrayContaining(['SAME_AREA', 'NEAR_PREVIOUS']));
    expect(of('second').why![0]).toBe('CLOSES_EARLY');
    expect(of('second').open).toEqual({ start: '07:00', end: '11:00' });
    expect(result.travel).toEqual({ minutes: 20, km: 10 });
  });
  it('reports unverified facts unless the team approved the place', () => {
    const facts = { hours: null, conditionalReasons: ['ENTRANCE_UNVERIFIED'] };
    const unverified = plan(day([stop('a', 0, { ...facts, approved: false })]));
    expect(unverified.of('a').status).toBe('SCHEDULED_CONDITIONAL');
    expect(plan(day([stop('a', 0, { hours: null })])).of('a').status).toBe('SCHEDULED_CHECKED');
  });
  it('gives the same day for the same places in any order', () => {
    const visits = [3, 1, 4, 0, 2].map((i) => stop(`p${i}`, i));
    // Starting from one end leaves a single best direction.
    const times = (list: EngineVisit[]) =>
      [...plan(day(list, { startAnchor: 0 })).rows].map(([id, row]) => `${id} ${row.from}`).sort();
    expect(times([...visits].reverse())).toEqual(times(visits));
  });
});
