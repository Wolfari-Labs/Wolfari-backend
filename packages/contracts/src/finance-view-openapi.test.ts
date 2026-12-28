import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import Ajv from 'ajv';
import addFormats from 'ajv-formats';
import { describe, expect, it } from 'vitest';
import { projectClosureReadiness } from '../../../apps/api-gateway/src/closure-http';
import { contributionManagementRoute } from '../../../apps/api-gateway/src/contribution-management-http';
import { projectContributionRequest } from '../../../apps/api-gateway/src/contribution-request-http';
import { projectExpense } from '../../../apps/api-gateway/src/expense-http';
import { projectFund } from '../../../apps/api-gateway/src/finance-proxy';
import { projectDeparture } from '../../../apps/api-gateway/src/membership-proxy';
import { receiptRoute } from '../../../apps/api-gateway/src/finance-receipt-http';
import { projectRefund } from '../../../apps/api-gateway/src/refund-http';

const id = '10000000-0000-4000-8000-000000000001';
const other = '20000000-0000-4000-8000-000000000001';
const time = { seconds: '0', nanos: 0 };
const ajv = new Ajv({ strict: false, allErrors: true });
addFormats(ajv);
/** The published contract must accept exactly what the projection returns. */
function documented<T>(file: string, name: string, value: T) {
  const spec = JSON.parse(
    readFileSync(resolve(process.cwd(), `docs/api/${file}.openapi.json`), 'utf8'),
  );
  const check = ajv.compile({ $ref: `#/components/schemas/${name}`, components: spec.components });
  expect(check(value), JSON.stringify(check.errors)).toBe(true);
  return value;
}

describe('Finance viewer state over HTTP', () => {
  const contribution = {
    id,
    request_id: id,
    fund_id: id,
    member_user_id: id,
    amount: '500000',
    status: 'CANCELLED',
    self_contribution: false,
    version: 2,
    finance_version: 3,
    cancelled_reason: 'Đổi người giữ quỹ',
    instruction_valid: false,
    instruction_invalid_reason: 'CONTRIBUTION_NOT_PENDING',
    replaced_by_contribution_id: other,
    available_actions: {},
  };
  const replacement = {
    ...contribution,
    id: other,
    status: 'PENDING',
    version: 1,
    cancelled_reason: undefined,
    instruction_valid: true,
    instruction_invalid_reason: undefined,
    replaced_by_contribution_id: undefined,
    replaces_contribution_id: id,
    transfer_evidence_available: true,
    transfer_evidence_object_key: 'PRIVATE/key',
    available_actions: { items: ['REPORT_TRANSFER'] },
    destination_snapshot: { recipient: { account_number: 'PRIVATE' } },
  };
  const request = {
    id,
    fund_id: id,
    title: 'Đợt 1',
    status: 'OPEN',
    version: 1,
    created_by_user_id: id,
    created_at: time,
    finance_version: 3,
    contributions: [contribution, replacement],
  };
  it('shows a cancelled contribution next to its replacement for the same member', () => {
    const view = documented(
      'finance-contributions',
      'ContributionRequest',
      projectContributionRequest(request, false),
    );
    expect(view.contributions).toMatchObject([
      { replaced_by_contribution_id: other, available_actions: [] },
      {
        replaces_contribution_id: id,
        available_actions: ['REPORT_TRANSFER'],
        transfer_evidence_available: true,
      },
    ]);
    expect(JSON.stringify(view)).not.toContain('PRIVATE');
    expect(() =>
      projectContributionRequest(
        { ...request, contributions: [{ ...replacement, id }, replacement] },
        false,
      ),
    ).toThrow();
    expect(contributionManagementRoute(`/api/v1/contributions/${id}/reissue`)).toEqual({
      method: 'POST',
      rpc: 'ReissueContribution',
      contribution_id: id,
    });
  });
  it('documents the evidence download at the path the router serves', () => {
    const spec = JSON.parse(
      readFileSync(resolve(process.cwd(), 'docs/api/finance-contributions.openapi.json'), 'utf8'),
    );
    const operation = spec.paths['/api/v1/contributions/{contribution_id}/evidence'].get;
    expect(Object.keys(operation.responses['200'].content)).toEqual([
      'image/jpeg',
      'image/png',
      'application/pdf',
    ]);
    expect(receiptRoute(`/api/v1/contributions/${id}/evidence`)).toEqual({
      kind: 'evidence',
      contributionId: id,
    });
  });
  it('omits viewer state an older Finance did not send', () => {
    const { instruction_valid, available_actions, transfer_evidence_available, ...old } =
      replacement;
    void instruction_valid;
    void transfer_evidence_available;
    void available_actions;
    const row = projectContributionRequest({ ...request, contributions: [old] }, false)
      .contributions![0]!;
    expect(row).not.toHaveProperty('available_actions');
    expect(row).not.toHaveProperty('instruction_valid');
    expect(row).not.toHaveProperty('transfer_evidence_available');
  });
  it('separates to transfer, awaiting confirmation and confirmed', () => {
    const zero = { amount: '0' };
    const totals = {
      to_transfer: zero,
      awaiting_confirmation: { amount: '500000', count: 1 },
      confirmed: zero,
    };
    const fund = {
      id,
      trip_id: id,
      holder_user_id: id,
      currency: 'VND',
      current_balance: '0',
      reserved_refund: '0',
      available_balance: '0',
      status: 1,
      finance_version: 1,
    };
    expect(projectFund(fund)).not.toHaveProperty('my_contributions');
    expect(
      documented(
        'finance-fund',
        'Fund',
        projectFund({
          ...fund,
          my_contributions: totals,
          all_contributions: totals,
          viewer: { is_holder: true },
          setup: {
            step: 'HOLDER_CONFIRMATION_REQUIRED',
            required_roles: ['HOLDER'],
            required_user_id: id,
          },
        }),
      ),
    ).toMatchObject({
      my_contributions: {
        to_transfer: { amount: '0', count: 0 },
        awaiting_confirmation: { amount: '500000', count: 1 },
        confirmed: { amount: '0', count: 0 },
      },
      viewer: { is_owner: false, is_holder: true, can_create_contribution_request: false },
      setup: {
        step: 'HOLDER_CONFIRMATION_REQUIRED',
        required_roles: ['HOLDER'],
        required_user_id: id,
      },
    });
  });
  it('projects who advanced an expense, the shortfall and who confirms a refund', () => {
    const base = {
      id,
      fund_id: id,
      amount: '3600000',
      created_at: time,
      updated_at: time,
      version: 1,
      finance_version: 1,
      available_actions: { items: ['REJECT'] },
    };
    expect(
      documented(
        'finance-expenses',
        'Expense',
        projectExpense({
          ...base,
          title: 'Khách sạn',
          status: 'SUBMITTED',
          created_by_user_id: id,
          receipt_available: false,
          advanced_by_user_id: other,
          available_balance_after: '0',
          shortfall_amount: '1400000',
        }),
      ),
    ).toMatchObject({
      advanced_by_user_id: other,
      shortfall_amount: '1400000',
      available_actions: ['REJECT'],
    });
    expect(
      documented(
        'finance-refunds',
        'Refund',
        projectRefund({
          ...base,
          member_user_id: id,
          status: 'HOLDER_REPORTED',
          reason: 'Dư',
          payer_user_id: id,
          verifier_required: true,
          available_actions: { items: ['ASSIGN_VERIFIER'] },
        }),
      ),
    ).toMatchObject({
      payer_user_id: id,
      next_confirmer_user_id: null,
      verifier_required: true,
      available_actions: ['ASSIGN_VERIFIER'],
    });
  });
  it('lists the records behind a closure blocker', () => {
    expect(
      documented(
        'finance-closures',
        'ClosureReadiness',
        projectClosureReadiness({
          fund_status: 'OPEN',
          current_balance: '0',
          blockers: [
            {
              kind: 'CONTRIBUTIONS_OPEN',
              count: 21,
              has_more_items: true,
              items: [
                {
                  id,
                  status: 'PENDING',
                  required_role: 'MEMBER',
                  required_user_id: other,
                  amount: '1',
                },
                { id: other, status: 'PENDING', required_role: 'OWNER' },
              ],
            },
          ],
        }),
      ).blockers,
    ).toEqual([
      {
        kind: 'CONTRIBUTIONS_OPEN',
        count: 21,
        has_more_items: true,
        items: [
          { id, status: 'PENDING', required_role: 'MEMBER', required_user_id: other, amount: '1' },
          {
            id: other,
            status: 'PENDING',
            required_role: 'OWNER',
            required_user_id: null,
            amount: null,
          },
        ],
      },
    ]);
  });
  it('keeps "Finance was not asked" apart from "nothing to waive" before leaving', () => {
    const row = { member_id: id, user_id: id, membership_revision: 4 };
    expect(
      documented(
        'trip-member-lifecycle',
        'DeparturePreview',
        projectDeparture({ ...row, blockers: [{ kind: 'TRIP_ARCHIVED', count: 1 }] }),
      ),
    ).toMatchObject({ can_leave: false, waived_contributions: null });
    expect(
      documented(
        'trip-member-lifecycle',
        'DeparturePreview',
        projectDeparture({
          ...row,
          can_leave: true,
          waived_contribution_amount: '0',
          packing_item_count: 1,
          packing_item_titles: ['Lều'],
        }),
      ),
    ).toEqual({
      ...row,
      can_leave: true,
      blockers: [],
      waived_contributions: { count: 0, amount: '0' },
      packing_items: { count: 1, titles: ['Lều'] },
    });
    expect(() => projectDeparture(row)).toThrow();
  });
});
