import type { OperationType, RejectionCode, ReviewType } from '@aqsati/contracts';
import type { Tx } from '../db/database.js';

export type Role = 'owner' | 'manager' | 'cashier' | 'collector' | 'accountant';

export interface PendingReview {
  type: ReviewType;
  severity: 'normal' | 'high';
  entityTable: string;
  entityId: string;
  customerId: string | null;
  details: Record<string, unknown>;
}

/** Everything a handler may know about the operation it is applying. */
export interface OpContext {
  tx: Tx;
  tenantId: string;
  device: { id: string; branchId: string; profile: 'shop' | 'collector'; collectorUserId: string | null };
  actor: { id: string; role: Role };
  approverId: string | null;
  operationId: string;
  type: OperationType;
  occurredAt: string;
  receivedAt: Date;
  /** Device time corrected by its known offset, never later than receivedAt (ADR-0015). */
  effectiveAt: Date;
  review(item: PendingReview): void;
}

/** Undoes the operation and stores it as rejected. The queue of the device goes on. */
export class Reject extends Error {
  constructor(
    readonly code: RejectionCode,
    readonly reason: string,
  ) {
    super(`${code}: ${reason}`);
  }
}

/** Columns shared by every ledger table. */
export function movement(ctx: OpContext) {
  return {
    operation_id: ctx.operationId, device_id: ctx.device.id, actor_user_id: ctx.actor.id,
    occurred_at: ctx.occurredAt, received_at: ctx.receivedAt,
  };
}

/** Removes the device's own copy of the movement columns. The server writes its own values. */
export function withoutLocal<T extends { actor_user_id?: string | undefined; occurred_at?: string | undefined }>(row: T): Omit<T, 'actor_user_id' | 'occurred_at'> {
  const { actor_user_id: _actor, occurred_at: _at, ...rest } = row;
  return rest;
}
