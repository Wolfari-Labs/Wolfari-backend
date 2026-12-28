import { FinanceReadError, UUID } from '../finance.errors';

export type SnapshotDestination = Readonly<{
  id: string;
  version: number;
  destinationType: 'VIETQR' | 'MOMO_SANDBOX';
  confirmedByHolderAt: Date | null;
  bankCode: string | null;
  accountNumber: string | null;
  accountName: string | null;
  momoPhone: string | null;
}>;
/** The immutable recipient a contribution is issued with. Private: never log or project it whole. */
export function destinationSnapshot(
  fundId: string,
  holderUserId: string,
  destination: SnapshotDestination,
  /** Fund version this was issued against: orders it with handovers without trusting a clock. */
  issuedFinanceVersion: number,
) {
  return {
    schema_version: 1,
    issued_finance_version: issuedFinanceVersion,
    destination_id: destination.id,
    fund_id: fundId,
    destination_version: destination.version,
    destination_type: destination.destinationType,
    holder_user_id: holderUserId,
    confirmed_by_holder_at: destination.confirmedByHolderAt!.toISOString(),
    recipient:
      destination.destinationType === 'VIETQR'
        ? {
            bank_code: destination.bankCode,
            account_number: destination.accountNumber,
            account_name: destination.accountName,
          }
        : { momo_phone: destination.momoPhone },
  };
}

/** Whether a stored instruction already names this Holder and this version of the destination. */
export function namesDestination(
  snapshot: unknown,
  holderUserId: string,
  destination: Readonly<{ id: string; version: number }> | null | undefined,
): boolean {
  const value = (snapshot ?? {}) as Record<string, unknown>;
  return (
    value.holder_user_id === holderUserId &&
    value.destination_id === destination?.id &&
    value.destination_version === destination?.version
  );
}

/** Validate immutable routing identity before treating a receipt as money held by the current Holder. */
export function destinationHolder(value: unknown, fundId: string): string {
  const record = (item: unknown): Record<string, unknown> =>
    item && typeof item === 'object' && !Array.isArray(item)
      ? (item as Record<string, unknown>)
      : {};
  const snapshot = record(value),
    recipient = record(snapshot.recipient);
  const text = (item: unknown): item is string =>
    typeof item === 'string' && item.trim().length > 0 && !/[\u0000-\u001f\u007f]/u.test(item);
  if (
    snapshot.schema_version !== 1 ||
    snapshot.fund_id !== fundId ||
    !text(snapshot.holder_user_id) ||
    !UUID.test(snapshot.holder_user_id) ||
    !text(snapshot.destination_id) ||
    !UUID.test(snapshot.destination_id) ||
    !Number.isInteger(snapshot.destination_version) ||
    Number(snapshot.destination_version) < 1 ||
    !text(snapshot.confirmed_by_holder_at) ||
    !Number.isFinite(Date.parse(snapshot.confirmed_by_holder_at)) ||
    (snapshot.destination_type === 'VIETQR'
      ? !['bank_code', 'account_number', 'account_name'].every((key) => text(recipient[key]))
      : snapshot.destination_type !== 'MOMO_SANDBOX' || !text(recipient.momo_phone))
  )
    throw new FinanceReadError('STATE_CONFLICT');
  return snapshot.holder_user_id.toLowerCase();
}

export function previousHolderReceiptAudit(
  previousHolder: string,
  currentHolder: string,
  confirmed?: true,
) {
  if (previousHolder === currentHolder) return {};
  if (confirmed !== true)
    throw new FinanceReadError('STATE_CONFLICT', 'PREVIOUS_HOLDER_CONFIRMATION_REQUIRED');
  return {
    previous_holder_transfer_confirmed: true,
    previous_holder_user_id: previousHolder,
    current_holder_user_id: currentHolder,
  };
}
