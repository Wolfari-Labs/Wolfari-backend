import { describe, expect, it } from 'vitest';
import { FinanceReadError } from '../finance.errors';
import {
  expenseCursor,
  parseCreateExpense,
  parseExpenseAction,
  parseExpenseConfirm,
  parseExpensePage,
  parseExpenseReasonAction,
  parseUpdateExpense,
} from './expense.input';

const fund = '10000000-0000-4000-8000-000000000001';
const expense = '10000000-0000-4000-8000-000000000002';
const invalid = (work: () => unknown) => {
  try {
    work();
  } catch (error) {
    expect(error).toBeInstanceOf(FinanceReadError);
    expect((error as FinanceReadError).code).toBe('VALIDATION_FAILED');
    return;
  }
  throw new Error('Expected validation error');
};

describe('expense input', () => {
  it('parses exact VND and optional draft metadata', () => {
    expect(
      parseCreateExpense({
        title: '  Taxi sân bay  ',
        description: '  Cả nhóm  ',
        amount: '009007199254740993',
        category: 'Di chuyển',
        receipt_object_key: null,
        paid_at: '2026-10-22T10:15:30.123+07:00',
        payment_method: 'CASH',
        expected_finance_version: 4,
      }),
    ).toMatchObject({
      title: 'Taxi sân bay',
      description: 'Cả nhóm',
      amount: 9007199254740993n,
      receiptObjectKey: null,
      expectedFinanceVersion: 4,
    });
  });

  it('preserves PATCH presence and rejects empty or unknown patches', () => {
    expect(
      parseUpdateExpense({
        description: null,
        amount: '12',
        expected_version: 2,
        expected_finance_version: 5,
      }),
    ).toEqual({
      description: null,
      amount: 12n,
      expectedVersion: 2,
      expectedFinanceVersion: 5,
    });
    invalid(() => parseUpdateExpense({ expected_version: 1, expected_finance_version: 1 }));
    invalid(() =>
      parseUpdateExpense({
        amount: '1',
        actor_user_id: fund,
        expected_version: 1,
        expected_finance_version: 1,
      }),
    );
  });

  it('requires positive int32 versions and positive int64 money', () => {
    for (const value of ['0', '-1', '9223372036854775808'])
      invalid(() =>
        parseCreateExpense({
          title: 'Taxi',
          amount: value,
          expected_finance_version: 1,
        }),
      );
    invalid(() => parseExpenseAction({ expected_version: 0, expected_finance_version: 1 }));
  });

  it('parses Holder confirmation and reason actions strictly', () => {
    expect(
      parseExpenseConfirm({
        paid_at: '2026-10-22T10:15:30.123+07:00',
        payment_method: '  BANK_TRANSFER  ',
        expected_version: 2,
        expected_finance_version: 4,
      }),
    ).toMatchObject({
      paidAt: new Date('2026-10-22T03:15:30.123Z'),
      paymentMethod: 'BANK_TRANSFER',
      expectedVersion: 2,
      expectedFinanceVersion: 4,
    });
    expect(
      parseExpenseReasonAction({
        reason: '  Duplicate expense  ',
        expected_version: 3,
        expected_finance_version: 5,
      }),
    ).toEqual({
      reason: 'Duplicate expense',
      expectedVersion: 3,
      expectedFinanceVersion: 5,
    });
    invalid(() =>
      parseExpenseConfirm({
        paid_at: null,
        payment_method: 'CASH',
        expected_version: 2,
        expected_finance_version: 4,
      }),
    );
    invalid(() =>
      parseExpenseReasonAction({
        reason: 'bad\u0000reason',
        expected_version: 2,
        expected_finance_version: 4,
      }),
    );
  });

  it('keeps the advancing member out of commands that do not send it, so old hashes still match', () => {
    const create = { title: 'Taxi', amount: '1000', expected_finance_version: 1 };
    expect(parseCreateExpense(create)).not.toHaveProperty('advancedByUserId');
    expect(parseCreateExpense({ ...create, advanced_by_user_id: fund }).advancedByUserId).toBe(
      fund,
    );
    invalid(() => parseCreateExpense({ ...create, advanced_by_user_id: 'someone' }));
    const update = { expected_version: 1, expected_finance_version: 1 };
    expect(parseUpdateExpense({ ...update, title: 'Bus' })).not.toHaveProperty('advancedByUserId');
    expect(
      parseUpdateExpense({ ...update, advanced_by_user_id: null }).advancedByUserId,
    ).toBeNull();
  });

  it('binds an opaque cursor to Fund and status while retaining microseconds', () => {
    const cursor = expenseCursor(
      { fundId: fund, status: 'DRAFT' },
      { at: '2026-10-22T03:15:30.123456Z', id: expense },
    );
    expect(parseExpensePage({ fund_id: fund, status: 'DRAFT', cursor })).toEqual({
      fundId: fund,
      status: 'DRAFT',
      limit: 20,
      after: { at: '2026-10-22T03:15:30.123456Z', id: expense },
    });
    invalid(() => parseExpensePage({ fund_id: fund, status: 'SUBMITTED', cursor }));
  });
});
