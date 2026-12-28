import { randomUUID } from 'node:crypto';
import type { DatabaseProvider } from '@wolfari/database';
import type { HandoverRow } from '../projections/handover-response';

type HandoverStep = 'ACCEPTED' | 'SIDE_CONFIRMED' | 'DISPUTED' | 'COMPLETED' | 'CANCELLED';
/** REFRESH_HOLDER_HANDOVER is left out: it only re-reads the figures, so nobody is told. */
const steps: Partial<Record<string, HandoverStep>> = {
  ACCEPT_HOLDER_HANDOVER: 'ACCEPTED',
  CONFIRM_HOLDER_HANDOVER: 'SIDE_CONFIRMED',
  DISPUTE_HOLDER_HANDOVER: 'DISPUTED',
  CANCEL_HOLDER_HANDOVER: 'CANCELLED',
};

/** Caller has just written `row` in this transaction and passes the resulting Fund version. */
export async function recordHandoverUpdate(
  client: Pick<DatabaseProvider, 'query'>,
  input: { scope: string; fundId: string; tripId: string; operationId: string; actor: string },
  row: Pick<HandoverRow, 'id' | 'status' | 'version'>,
  financeVersion: number,
  correlation: string,
): Promise<void> {
  const step = row.status === 'COMPLETED' ? 'COMPLETED' : steps[input.scope];
  if (!step) return;
  await client.query(
    `INSERT INTO outbox_events(event_id,event_type,schema_version,aggregate_id,aggregate_version,correlation_id,payload,aggregate_type,producer,operation_id,trip_id,actor_user_id)
     VALUES($1,'HolderHandoverUpdated',3,$2,$3,$4,$5::jsonb,'Fund','Finance',$6,$7,$8)`,
    [
      randomUUID(),
      input.fundId,
      financeVersion,
      correlation,
      JSON.stringify({
        fund_id: input.fundId,
        trip_id: input.tripId,
        handover_id: row.id,
        handover_version: row.version,
        step,
        finance_version: financeVersion,
      }),
      input.operationId,
      input.tripId,
      input.actor,
    ],
  );
}
