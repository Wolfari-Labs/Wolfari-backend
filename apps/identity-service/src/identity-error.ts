export class IdentityError extends Error {
  constructor(
    public readonly code: string,
    public readonly status: number,
    public readonly publicMessage = 'Không thể hoàn tất yêu cầu',
    public readonly details: Record<string, unknown> | null = null,
  ) { super(code); }
}
