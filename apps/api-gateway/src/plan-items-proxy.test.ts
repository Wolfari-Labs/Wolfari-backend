import { describe, expect, it } from 'vitest';
import { planItemRoute } from './plan-items-proxy';
const root = '/api/v1/trips/10000000-0000-4000-8000-000000000001';
const id = '20000000-0000-4000-8000-000000000001';
describe('Plan collection Gateway routes', () => {
  it('maps supported actions and rejects methods that would change their meaning', () => {
    expect(planItemRoute('POST', root + '/selected-locations')).toMatchObject({
      entity_type: 'SELECTED_LOCATION',
      action: 'CREATE',
    });
    expect(planItemRoute('PATCH', root + '/packing-items/' + id + '/completion')).toMatchObject({
      entity_type: 'PACKING_ITEM',
      action: 'COMPLETE',
      item_id: id,
    });
    expect(planItemRoute('DELETE', root + '/packing-items/' + id)).toMatchObject({
      action: 'DELETE',
    });
    expect(planItemRoute('PUT', root + '/selected-locations/order')).toMatchObject({
      entity_type: 'SELECTED_LOCATION',
      action: 'REORDER',
      item_id: undefined,
    });
    expect(planItemRoute('POST', root + '/selected-locations/order')).toBeNull();
    expect(() => planItemRoute('PUT', root + '/packing-items/order')).toThrow();
    expect(planItemRoute('POST', root + '/dress-codes')).toBeNull();
    expect(planItemRoute('PATCH', root + '/packing-items')).toBeNull();
    expect(() => planItemRoute('POST', '/api/v1/trips/invalid/packing-items')).toThrow();
  });
});
