import assert from 'node:assert/strict';
import test from 'node:test';
import { complaints, core, places, planTrip, trips } from './trips.mjs';

const [FRIDAY, SATURDAY, SUNDAY] = ['2027-01-08', '2027-01-09', '2027-01-10'];
const plans = new Map(trips.map(({ id }) => [id, planTrip(id)]));
const dayOf = (plan, key) => plan.timeline.find((day) => day.visits.some((v) => v.id === key));
const visit = (plan, key) => dayOf(plan, key)?.visits.find((v) => v.id === key);
const named = (text) => Object.keys(places).find((key) => places[key].name.includes(text));
const legMinutes = ({ trip }, from, to) => trip.seconds[trip.nodes[from]][trip.nodes[to]] / 60;

test('no trip gives a traveller a reason to complain', () => {
  for (const [id, plan] of plans) assert.deepEqual(complaints(plan), [], id);
});
test('the checker itself notices bad plans', () => {
  const broken = (change) => {
    const plan = structuredClone(plans.get('da-nang-food'));
    change(plan.timeline.find((day) => day.visits.length > 5));
    return complaints(plan).join('\n');
  };
  assert.match(
    broken((day) => (day.visits[1].start = day.visits[0].start)),
    /overlap/,
  );
  assert.match(
    broken((day) => (day.visits[0].start += 3)),
    /odd start/,
  );
  assert.match(
    broken((day) => (day.visits[1].start = day.visits[0].end)),
    /no time to move/,
  );
  assert.match(
    broken((day) => day.visits.forEach((v) => ((v.start += 900), (v.end += 900)))),
    /closed/,
  );
  assert.match(
    broken((day) => day.visits.splice(1, day.visits.length - 2)),
    /idle|lunch/,
  );
});
test('a plan drives less than the saved order, and never visits a closed place', () => {
  for (const [id, { before, after }] of plans) {
    // Every trip counts the same visits before and after, so a shorter drive is a real saving.
    assert.ok(after.travel_minutes <= before.travel_minutes, `${id} drives more than before`);
    assert.ok(before.closed_visits > 0 && after.closed_visits === 0, id);
    assert.equal(after.tight_transfers + after.overlaps, 0, id);
  }
});
test('the same trip always gets the same plan, whatever the machine is doing', () => {
  const again = planTrip('da-nang-hotel');
  assert.deepEqual(again.timeline, plans.get('da-nang-hotel').timeline);
  assert.equal(again.evaluations, plans.get('da-nang-hotel').evaluations);
});

test('Da Nang: Ba Na fills its day, the old town is one evening, the fire show is not missed', () => {
  for (const id of ['da-nang-highlights', 'da-nang-food', 'da-nang-hotel', 'da-nang-short-days']) {
    const plan = plans.get(id);
    const baNa = dayOf(plan, 'dn-ba-na-hills');
    assert.equal(dayOf(plan, 'dn-cau-vang'), baNa, `${id}: Golden Bridge is inside Ba Na`);
    assert.ok(baNa.visits[0].id === 'dn-cau-vang' && baNa.visits[0].start <= 540, id);
    assert.deepEqual(
      baNa.breaks.filter((b) => b.kind === 'LUNCH'),
      [],
      `${id}: lunch is up there`,
    );
    // Chùa Cầu stands in the old town: same day, next to it.
    const town = dayOf(plan, 'dn-pho-co-hoi-an');
    const order = town.visits.map((v) => v.id);
    assert.equal(dayOf(plan, 'dn-chua-cau-hoi-an'), town, id);
    assert.ok(town.visits.find((v) => v.id === 'dn-pho-co-hoi-an').end >= 1080, `${id}: lanterns`);
    assert.ok(order.indexOf('dn-chua-cau-hoi-an') >= order.length - 3, id);
    const show = visit(plan, 'dn-cau-rong');
    assert.ok([SATURDAY, SUNDAY].includes(dayOf(plan, 'dn-cau-rong').date), `${id}: weekend show`);
    assert.ok(show.start <= 1260 && show.end >= 1260, `${id}: there at 21:00`);
  }
});
test('Da Nang highlights: no day crosses the region twice', () => {
  const plan = plans.get('da-nang-highlights');
  assert.equal(plan.unassigned.length, 0);
  assert.ok(plan.after.travel_minutes <= 158);
  assert.notEqual(dayOf(plan, 'dn-my-son'), dayOf(plan, 'dn-deo-hai-van'));
});
test('Da Nang with restaurants: every saved meal is used and nothing is dropped', () => {
  const plan = plans.get('da-nang-hotel');
  assert.deepEqual(plan.unassigned, []);
  assert.ok(plan.timeline.every((day) => day.breaks.length <= 1));
});
test('too many places: must-sees stay, and what is left out has a true reason', () => {
  const plan = plans.get('da-nang-too-many');
  const out = new Map(plan.unassigned.map((u) => [u.id, u.reason]));
  for (const key of plan.trip.places)
    if (places[key].priority === 5 && key !== 'dn-cu-lao-cham') assert.ok(!out.has(key), key);
  assert.equal(out.get('dn-cu-lao-cham'), 'OUT_OF_SEASON');
});
test('Ho Chi Minh City: Vung Tau is another trip, not a stop after Cu Chi', () => {
  const plan = plans.get('ho-chi-minh-city');
  assert.deepEqual(
    plan.unassigned.map((u) => u.reason),
    ['TOO_FAR'],
  );
  for (const { visits } of plan.timeline)
    visits.slice(1).forEach((v, i) => assert.ok(legMinutes(plan, visits[i].id, v.id) <= 70));
});
test('Quang Ninh: a five-hour cruise leaves room for the places nearby', () => {
  const plan = plans.get('quang-ninh');
  assert.deepEqual(plan.unassigned, []);
  assert.ok(dayOf(plan, named('Vịnh Hạ Long')).visits.length >= 3);
});
test('Hai Phong: Cat Ba island is one day', () => {
  const plan = plans.get('hai-phong');
  assert.deepEqual(plan.unassigned, []);
  const island = plan.trip.places.filter((key) => places[key].area === 'Cát Bà');
  assert.equal(new Set(island.map((key) => dayOf(plan, key).date)).size, 1);
});
test('Hanoi: the Mausoleum comes before it closes at 11:00', () => {
  for (const id of ['hanoi', 'hanoi-day'])
    assert.ok(visit(plans.get(id), named('Lăng Bác')).end <= 660, id);
});

test('one day in Da Nang, with and without a saved lunch that has no location', () => {
  const day = {
    dates: [SATURDAY],
    places: ['dn-bao-tang-cham', 'dn-cho-han', 'dn-ngu-hanh-son', 'dn-bien-my-khe', 'dn-cau-rong'],
  };
  const plain = planTrip('da-nang-food', day);
  const lunch = planTrip('da-nang-food', {
    ...day,
    saved: [{ id: 'lunch', date: SATURDAY, from: '12:00', to: '13:00' }],
  });
  for (const plan of [plain, lunch]) {
    assert.deepEqual(plan.unassigned, []);
    assert.deepEqual(complaints(plan), []);
  }
  // The museum is open before noon, so nobody waits for lunch first.
  assert.ok(visit(plain, 'dn-bao-tang-cham').end <= 720);
  assert.ok(!lunch.timeline[0].breaks.some((b) => b.kind === 'LUNCH'));
  const afternoon = planTrip('da-nang-food', { ...day, day: ['14:00', '22:00'] });
  assert.equal(afternoon.timeline[0].visits.length, 4);
});
test('pace changes how much a day holds', () => {
  const stops = (pace) =>
    planTrip('da-nang-too-many', { pace }).timeline.map((d) => d.visits.length);
  const [relaxed, packed] = [stops('RELAXED'), stops('PACKED')];
  const sum = (list) => list.reduce((a, b) => a + b, 0);
  assert.ok(sum(relaxed) < sum(packed), `${relaxed} / ${packed}`);
});
test('a locked activity keeps its time and the rest of the day works around it', () => {
  const plan = planTrip('da-nang-food', {
    dates: [FRIDAY],
    places: ['dn-bao-tang-cham', 'dn-cho-han', 'dn-bien-my-khe'],
    saved: [{ id: 'train', date: FRIDAY, from: '10:00', to: '11:00', place: 'dn-ngu-hanh-son' }],
  });
  const locked = plan.timeline[0].visits.find((v) => v.id === 'train');
  assert.deepEqual([locked.start, locked.end, locked.status], [600, 660, 'RETAINED_FIXED']);
  assert.deepEqual(locked.reasons, ['FIXED']);
  assert.equal(plan.timeline[0].visits.length, 4);
});
test('the amount of search has a limit, so a busy trip cannot take the service with it', () => {
  // Counted in tried days, not in seconds: a loaded machine must not fail this.
  for (const [id, { evaluations }] of plans)
    assert.ok(evaluations <= core.DSS_POLICY.tripEvaluations, `${id}: ${evaluations}`);
});
