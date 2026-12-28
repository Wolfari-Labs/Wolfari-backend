import { Inject, Injectable } from '@nestjs/common';
import { DatabaseProvider } from '@wolfari/database';
import { FinanceReadError } from '../finance.errors';

export type FinanceFile = {
  object_key: string;
  fund_id: string;
  uploader_user_id: string;
  sha256: string;
  mime_type: string;
  size_bytes: number;
  state: 'UPLOADING' | 'READY' | 'DELETING';
  contribution_id: string | null;
  expense_id: string | null;
};
@Injectable()
export class ReceiptRepository {
  constructor(@Inject(DatabaseProvider) private readonly db: DatabaseProvider) {}

  async create(file: Omit<FinanceFile, 'state' | 'contribution_id' | 'expense_id'>) {
    await this.db.withTransaction(async (tx) => {
      const fund = await tx.query('SELECT status FROM funds WHERE id=$1 FOR UPDATE', [
        file.fund_id,
      ]);
      if (!fund.rows[0]) throw new FinanceReadError('RESOURCE_NOT_FOUND');
      if (fund.rows[0].status !== 'OPEN') throw new FinanceReadError('STATE_CONFLICT');
      await tx.query(
        `INSERT INTO finance_files
        (object_key,fund_id,uploader_user_id,sha256,mime_type,size_bytes)
        VALUES ($1,$2,$3,$4,$5,$6)`,
        [
          file.object_key,
          file.fund_id,
          file.uploader_user_id,
          file.sha256,
          file.mime_type,
          file.size_bytes,
        ],
      );
    });
  }
  async ready(key: string) {
    const result = await this.db.query(
      `UPDATE finance_files SET state='READY'
      WHERE object_key=$1 AND state='UPLOADING'`,
      [key],
    );
    if (result.rowCount !== 1) throw new FinanceReadError('SERVICE_UNAVAILABLE');
  }
  async pendingAttachment(
    fund: string,
    key: string,
    uploader: string,
    currentContribution?: string,
    currentExpense?: string,
  ): Promise<FinanceFile> {
    const result = await this.db.query<FinanceFile>(
      `SELECT * FROM finance_files WHERE fund_id=$1 AND object_key=$2 AND uploader_user_id=$3
       AND state='READY' AND (bound_at IS NULL
         OR (contribution_id=$4::uuid AND expense_id IS NULL)
         OR (expense_id=$5::uuid AND contribution_id IS NULL))`,
      [fund, key, uploader, currentContribution ?? null, currentExpense ?? null],
    );
    if (!result.rows[0]) throw new FinanceReadError('STATE_CONFLICT');
    return result.rows[0];
  }
  async readable(fund: string, key: string, actor: string): Promise<FinanceFile> {
    const result = await this.db.query<FinanceFile>(
      `SELECT ff.* FROM finance_files ff
      JOIN funds f ON f.id=ff.fund_id
      LEFT JOIN contributions c ON c.id=ff.contribution_id AND c.fund_id=ff.fund_id
      LEFT JOIN fund_expenses e ON e.id=ff.expense_id AND e.fund_id=ff.fund_id AND e.deleted_at IS NULL
      WHERE ff.fund_id=$1 AND ff.object_key=$2 AND ff.state='READY' AND ff.bound_at IS NOT NULL
        AND (e.id IS NOT NULL OR (c.id IS NOT NULL AND ($3=c.member_user_id OR $3=f.holder_user_id)))`,
      [fund, key, actor],
    );
    if (!result.rows[0]) throw new FinanceReadError('RESOURCE_NOT_FOUND');
    return result.rows[0];
  }

  async expenseFund(expenseId: string): Promise<string> {
    const result = await this.db.query<{ fund_id: string }>(
      'SELECT fund_id FROM fund_expenses WHERE id=$1 AND deleted_at IS NULL',
      [expenseId],
    );
    if (!result.rows[0]) throw new FinanceReadError('RESOURCE_NOT_FOUND');
    return result.rows[0].fund_id;
  }

  /** Only the current attachment can be resolved by expense ID, never an older bound file. */
  async readableExpense(fund: string, expenseId: string): Promise<FinanceFile> {
    const result = await this.db.query<FinanceFile>(
      `SELECT ff.* FROM fund_expenses e
       JOIN finance_files ff ON ff.object_key=e.receipt_object_key AND ff.expense_id=e.id
         AND ff.fund_id=e.fund_id AND ff.contribution_id IS NULL
       WHERE e.id=$1 AND e.fund_id=$2 AND e.deleted_at IS NULL
         AND ff.state='READY' AND ff.bound_at IS NOT NULL`,
      [expenseId, fund],
    );
    if (!result.rows[0]) throw new FinanceReadError('RESOURCE_NOT_FOUND');
    return result.rows[0];
  }

  async contributionFund(contributionId: string): Promise<string> {
    const result = await this.db.query<{ fund_id: string }>(
      'SELECT fund_id FROM contributions WHERE id=$1',
      [contributionId],
    );
    if (!result.rows[0]) throw new FinanceReadError('RESOURCE_NOT_FOUND');
    return result.rows[0].fund_id;
  }

  /** The current evidence, only for the contributing member and whoever holds the Fund now. */
  async readableEvidence(
    fund: string,
    contributionId: string,
    actor: string,
  ): Promise<FinanceFile> {
    const result = await this.db.query<FinanceFile>(
      `SELECT ff.* FROM contributions c
       JOIN funds f ON f.id=c.fund_id
       JOIN finance_files ff ON ff.object_key=c.transfer_evidence_object_key
         AND ff.contribution_id=c.id AND ff.fund_id=c.fund_id AND ff.expense_id IS NULL
       WHERE c.id=$1 AND c.fund_id=$2 AND ($3=c.member_user_id OR $3=f.holder_user_id)
         AND ff.state='READY' AND ff.bound_at IS NOT NULL`,
      [contributionId, fund, actor],
    );
    if (!result.rows[0]) throw new FinanceReadError('RESOURCE_NOT_FOUND');
    return result.rows[0];
  }

  /** Internal business writer: caller holds Fund lock and Trip mutation guard.
   * Object must first be verified by ReceiptStorage.verify; no storage RPC inside this transaction.
   * Lock order is Fund -> file; READY is rechecked here against the cleanup claimant.
   */
  async bind(
    tx: Pick<DatabaseProvider, 'query'>,
    fund: string,
    key: string,
    uploader: string,
    target: { contributionId: string } | { expenseId: string },
    reuseCurrent = false,
  ) {
    await tx.query('SELECT id FROM funds WHERE id=$1 FOR UPDATE', [fund]);
    const result = await tx.query<FinanceFile>(
      'SELECT * FROM finance_files WHERE fund_id=$1 AND object_key=$2 FOR UPDATE',
      [fund, key],
    );
    const row = result.rows[0];
    if (reuseCurrent && row?.uploader_user_id === uploader && row.state === 'READY') {
      if (
        'contributionId' in target &&
        row.contribution_id === target.contributionId &&
        !row.expense_id
      )
        return;
      if ('expenseId' in target && row.expense_id === target.expenseId && !row.contribution_id)
        return;
    }
    if (
      !row ||
      row.uploader_user_id !== uploader ||
      row.state !== 'READY' ||
      row.contribution_id ||
      row.expense_id
    )
      throw new FinanceReadError('STATE_CONFLICT');
    await tx.query(
      `UPDATE finance_files SET contribution_id=$2,expense_id=$3,bound_at=clock_timestamp()
      WHERE object_key=$1`,
      [
        key,
        'contributionId' in target ? target.contributionId : null,
        'expenseId' in target ? target.expenseId : null,
      ],
    );
  }

  async claimExpired(): Promise<string | undefined> {
    return this.db.withTransaction(async (tx) => {
      // Selection is unlocked. Recheck after Fund lock so attachment and deletion serialize.
      const candidate = await tx.query<{
        object_key: string;
        fund_id: string;
      }>(`SELECT object_key,fund_id
        FROM finance_files WHERE bound_at IS NULL AND cleanup_after <= clock_timestamp()
        ORDER BY cleanup_after,object_key LIMIT 1`);
      const row = candidate.rows[0];
      if (!row) return;
      await tx.query('SELECT id FROM funds WHERE id=$1 FOR UPDATE', [row.fund_id]);
      const claimed = await tx.query(
        `UPDATE finance_files SET state='DELETING',
        cleanup_after=clock_timestamp()+interval '1 hour'
        WHERE object_key=$1 AND bound_at IS NULL AND cleanup_after <= clock_timestamp() RETURNING object_key`,
        [row.object_key],
      );
      // Keep tombstones and revisit them: a delayed object write after a crash must also be removed.
      return claimed.rowCount === 1 ? row.object_key : undefined;
    });
  }
}
