/* Generated from schemas/events-v2.schema.json. Do not edit by hand. */

export type WolfariEventV2 = (
  | {
      actor_user_id?: Uuid;
      system_actor?: null;
      [k: string]: unknown;
    }
  | {
      actor_user_id?: null;
      system_actor?: string;
      [k: string]: unknown;
    }
) & {
  event_type?: 'HolderHandoverRequested';
  producer?: 'Finance';
  aggregate_type?: 'Fund';
  payload?: HolderHandoverRequested;
  [k: string]: unknown;
} & {
  event_id: Uuid;
  event_type: string;
  schema_version: 2;
  occurred_at: Instant;
  producer: 'Identity' | 'Trip' | 'Finance' | 'ExportWorker';
  aggregate_type: string;
  aggregate_id: Uuid;
  aggregate_version: PositiveInt;
  correlation_id: Uuid;
  causation_id: Uuid | null;
  operation_id: Uuid | null;
  trip_id: Uuid | null;
  actor_user_id: Uuid | null;
  system_actor: string | null;
  payload: {
    [k: string]: unknown;
  };
};
export type Uuid = string;
export type PositiveInt = number;
export type Instant = string;

export interface HolderHandoverRequested {
  fund_id: Uuid;
  trip_id: Uuid;
  handover_id: Uuid;
  finance_version: PositiveInt;
}
