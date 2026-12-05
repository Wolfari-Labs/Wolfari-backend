import assert from 'node:assert/strict';
import test from 'node:test';
import { parseAccessHours } from './dss-hours.mjs';
import { extractOfficialHours } from './dss-enrichment.mjs';

test('missing tag differs from a positive 24/7 assertion',()=>{
  assert.equal(parseAccessHours(null).weekly,null);
  assert.equal(parseAccessHours('24/7').weekly.length,7);
  assert.equal(parseAccessHours('24/7').weekly[0].closes,1440);
});
test('split shifts and overnight retain separate local intervals',()=>{
  const actual=parseAccessHours('Fr-Mo 07:30-11:00,13:00-19:00; Tu 21:15-01:00');
  assert.equal(actual.status,'SOURCE_SUPPORTED');
  assert.deepEqual(actual.weekly.at(-1),{day:2,opens:1275,closes:60,end_day_offset:1});
  assert.equal(actual.weekly.length,9);
});
test('unsupported exceptions and impossible clock values remain raw and unresolved',()=>{
  for(const raw of ['Mo-Su 09:00-17:00; PH off','sunrise-sunset','Mo 23:75-25:00','Mo 08:00-12:00; Mo off']){
    assert.deepEqual([parseAccessHours(raw).raw,parseAccessHours(raw).status,parseAccessHours(raw).weekly],[raw,'PARSE_FAILED',null]);
  }
});

const operator={entity_names:['Bảo tàng X']};
function html(entities) {return '<script type="application/ld+json">'+JSON.stringify({'@graph':entities})+'</script>';}
const entity={name:'Bảo tàng X',openingHoursSpecification:{dayOfWeek:'https://schema.org/Tuesday',opens:'08:30',closes:'17:00'}};
test('official structured hours require exact entity and preserve date limitations',()=>{
  assert.equal(extractOfficialHours(html([{...entity,name:'Cafe X'}]),operator).status,'NOT_AVAILABLE');
  const accepted=extractOfficialHours(html([entity]),operator);
  assert.deepEqual(accepted.value.weekly,[{day:2,opens:510,closes:1020,end_day_offset:0}]);
  assert.equal(extractOfficialHours(html([{...entity,specialOpeningHoursSpecification:[{}]}]),operator).status,'PARSE_FAILED');
  assert.equal(extractOfficialHours(html([entity,{...entity,openingHoursSpecification:{...entity.openingHoursSpecification,opens:'12:00'}}]),operator).status,'CONFLICT');
});