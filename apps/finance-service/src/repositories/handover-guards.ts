import type { DatabaseProvider } from '@wolfari/database';
import { FinanceReadError } from '../finance.errors';

/**
 * True when the Fund changed hands after this contribution was issued. Its instruction then names an
 * account nobody confirmed since, even if the same person holds the Fund again.
 */
export const issuedBeforeHandoverSql = (contribution: string) =>
  `EXISTS(SELECT 1 FROM fund_holder_handovers done WHERE done.fund_id=${contribution}.fund_id
         AND done.status='COMPLETED' AND done.completed_at>${contribution}.created_at)`;

/** Caller holds the Fund lock used by all handover transitions. */
export async function assertNoHandover(
  client: Pick<DatabaseProvider, 'query'>,
  fundId: string,
  acceptedOnly = false,
) {
  const result = await client.query(
    `SELECT id FROM fund_holder_handovers WHERE fund_id=$1
     AND status=ANY($2::varchar[]) LIMIT 1`,
    [fundId, acceptedOnly ? ['ACCEPTED'] : ['NOMINATED', 'ACCEPTED']],
  );
  if (result.rows.length) throw new FinanceReadError('STATE_CONFLICT', 'HANDOVER_IN_PROGRESS');
}
