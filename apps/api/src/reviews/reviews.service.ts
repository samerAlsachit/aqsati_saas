import { Injectable } from '@nestjs/common';
import type { ParsedChanges } from '@aqsati/contracts';
import { uuidv7 } from 'uuidv7';
import { movement, Reject, withoutLocal, type OpContext, type PendingReview } from '../sync/context.js';

@Injectable()
export class ReviewsService {
  async open(ctx: Pick<OpContext, 'tx' | 'tenantId' | 'operationId' | 'device' | 'receivedAt'>, items: readonly PendingReview[]): Promise<void> {
    await ctx.tx.insert('review_items', items.map((item) => ({
      tenant_id: ctx.tenantId, id: uuidv7(), operation_id: ctx.operationId, device_id: ctx.device.id, collector_user_id: ctx.device.collectorUserId,
      type: item.type, severity: item.severity, entity_table: item.entityTable, entity_id: item.entityId, customer_id: item.customerId,
      details: item.details, received_at: ctx.receivedAt,
    })));
  }

  /** An item is never deleted. Its resolution is a new row. */
  async resolve(ctx: OpContext, { put }: ParsedChanges<'review.resolve'>): Promise<void> {
    const { id, data } = put.review_resolutions[0]!;
    if ((data.review_item_id === null) === (data.rejected_operation_id === null)) throw new Reject('MALFORMED', 'a resolution is for exactly one subject');
    const [table, subject] = data.review_item_id ? ['review_items', data.review_item_id] : ['rejected_operations', data.rejected_operation_id];
    const found = await ctx.tx.maybeOne<{ collector_user_id: string | null }>(`SELECT collector_user_id FROM ${table} WHERE id = $1`, [subject]);
    if (!found) throw new Reject('PARENT_MISSING', 'the item does not exist');
    await ctx.tx.insert('review_resolutions', [{ tenant_id: ctx.tenantId, id, ...withoutLocal(data), collector_user_id: found.collector_user_id, ...movement(ctx) }]);
  }
}
